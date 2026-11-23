import { chromium, type Browser, type Page, type CDPSession } from 'playwright';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { FollowerTickRecorder } from '../src/follower-tick-recorder.js';
import { attachFollowerShutdown } from '../src/follower-capture-shutdown.js';
import { extractFollowerTicksFromMessage } from '../src/follower-tick-capture.js';
import { existsSync, readFileSync, appendFileSync, openSync, fstatSync, readSync, closeSync, mkdirSync } from 'node:fs';
import { WhaleTokenFocus, mergeFocusedMints } from '../src/whale-token-focus.js';
import { Connection, PublicKey } from '@solana/web3.js';
import { WalletFollowerLane, type WalletTradeSignal } from '../src/wallet-follower-lane.js';
import { SmartDipFollowerLane } from '../src/smart-dip-follower-lane.js';
import { MultiScenarioDryRunEngine } from '../src/multi-scenario-dryrun-engine.js';
import { isAp, type ApQuoteTicket } from '../src/ap-paper-accounting.js';
import { executeApPaperQuote, apBrowserSellQuote, type ApPaperDependencies, type ApPaperRequest } from '../src/ap-paper-execution.js';
import { ApExitMonitor, AP_MONITOR_DEFAULTS } from '../src/ap-exit-monitor.js';
import { SingleDevWalletWatcher } from '../src/dev-wallet-watcher.js';
import { SmartMoneyConvergenceRadar } from '../src/smartmoney-convergence-radar.js';
import { getBrowserBuySwapRoute, getBrowserSellSwapRoute, DEFAULT_SWAP_WALLET } from '../src/browser-swap-route.js';
import { getSolanaRpcUrl, getSolanaRpcWsUrl } from './solana-rpc-config.mjs';
import {
  readFollowerLiveConfig,
  saveFollowerLiveConfig,
  readFollowerRealState,
  writeFollowerRealState,
  auditFollowerReal,
  atomicWriteJson,
  getCompletedRealBuysCount,
  generateFollowerPositionId,
  REAL_ACTIVE_STATUSES,
  type FollowerRealPosition,
  type FollowerLiveConfig,
} from '../src/follower-live-store.js';
import { FollowerLiveAdapter } from '../src/follower-live-adapter.js';
import { isScenarioAllowedForRealOrder as _guardIsScenarioAllowed, getScenarioStakeUsd, scenarioSellBaseUnits, settleScenarioRealSell } from '../src/autobuy-scenario-guard.js';

const TARGET_WALLET = '3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34';
const CDP_ENDPOINT = process.env.CDP_ENDPOINT || 'http://127.0.0.1:9223';
const WALLET_PAGE_URL = `https://gmgn.ai/sol/address/${TARGET_WALLET}`;

export interface RunnerOptions {
  cdpEndpoint?: string;
  targetWallet?: string;
  dryRun?: boolean;
  onceSeconds?: number;
  dataDir?: string;
  skipSmartMoneyRadar?: boolean;
  label?: string;
}

function formatWibDate(dateMs: number): string {
  const d = new Date(dateMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  // Format WIB (UTC+7)
  const utc = d.getTime() + d.getTimezoneOffset() * 60000;
  const wib = new Date(utc + 7 * 3600000);
  const year = wib.getFullYear();
  const month = pad(wib.getMonth() + 1);
  const day = pad(wib.getDate());
  const hours = pad(wib.getHours());
  const minutes = pad(wib.getMinutes());
  const seconds = pad(wib.getSeconds());
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds} WIB`;
}

function formatAmount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toFixed(2);
}

function readLastJsonlRecord(filePath: string): any | null {
  if (!existsSync(filePath)) return null;
  let fd: number | null = null;
  try {
    fd = openSync(filePath, 'r');
    let position = fstatSync(fd).size;
    let tail = '';
    while (position > 0 && tail.length < 1024 * 1024) {
      const length = Math.min(8192, position);
      position -= length;
      const chunk = Buffer.alloc(length);
      readSync(fd, chunk, 0, length, position);
      tail = chunk.toString('utf8') + tail;
      const lines = tail.split(/\r?\n/).filter(Boolean);
      if (lines.length >= 2 || position === 0) {
        for (let i = lines.length - 1; i >= 0; i--) {
          try { return JSON.parse(lines[i]); } catch {}
        }
        return null;
      }
    }
  } catch {} finally {
    if (fd !== null) closeSync(fd);
  }
  return null;
}

export class WalletFollowerRunner {
  public apPaperDependencies?: ApPaperDependencies;
  private apExitMonitor?: ApExitMonitor;
  private apMonitorInterval?: NodeJS.Timeout;
  private cdpEndpoint: string;
  public readonly targetWallet: string;
  public readonly label: string;
  public readonly skipSmartMoneyRadar: boolean;
  private dryRun: boolean;
  public readonly lane: WalletFollowerLane;
  public readonly smartDipLane: SmartDipFollowerLane;
  public readonly multiDryRunEngine: MultiScenarioDryRunEngine;
  public readonly devWatcher: SingleDevWalletWatcher;
  public readonly smartMoneyRadar?: SmartMoneyConvergenceRadar;

  public get walletPageUrl(): string {
    return `https://gmgn.ai/sol/address/${this.targetWallet}?chain=sol`;
  }
  private solConnection: Connection = new Connection(getSolanaRpcUrl());
  private browser: Browser | null = null;
  private page: Page | null = null;
  private cdp: CDPSession | null = null;
  private isRunning = false;
  private subscribedTokens: Set<string> = new Set();
  private whaleTokenFocus = new WhaleTokenFocus();
  private inFlightBuyMints: Set<string> = new Set();
  private inFlightSellMints: Set<string> = new Set();
  private liveAdapter: FollowerLiveAdapter = new FollowerLiveAdapter();
  private dataDir: string = path.resolve(process.cwd(), 'data');
  private lastReadinessCheck = 0;
  private solPriceUsd = 101.5;
  private lastMtmLogAt = 0;
  private lastWsFrameReceivedAt: number = Date.now();
  private lastTabReloadAt: number = Date.now();
  private lastScheduledReloadAt: number = Date.now();
  private processedTxHashes: Set<string> = new Set();
  private fastSellRetryInterval: NodeJS.Timeout | null = null;
  private timeStopInterval: NodeJS.Timeout | null = null;
  private probeQueue: Array<{
    side: 'BUY' | 'SELL';
    scenarioId: string;
    signal: WalletTradeSignal;
    stakeUsd: number;
    tokens?: number;
    priceUsd: number;
    reason: string;
    actionId?: string | null;
  }> = [];
  private isProcessingProbeQueue = false;
  private startTimeSec: number = Math.floor(Date.now() / 1000);
  private tickRecorder: FollowerTickRecorder | null = null;
  private pendingRentCallbacks=0;
  private captureSessionId = `${new Date().toISOString().replace(/[:.]/g, '-')}_${randomUUID()}`;
  private captureConnectionId = 'unknown';
  private captureReceiveSequence = 0;
  private captureFirstTicks = new Set<string>();
  private gmgnSocketIds = new Set<string>();
  private otherSocketIds = new Set<string>();
  private unknownCaptureSocketIds = new Set<string>();
  private desiredSubscriptionMints = new Set<string>();

  private captureLifecycle(event: string, detail: Record<string, unknown> = {}): void {
    try { this.tickRecorder?.lifecycle({event,at:Date.now(),...detail}); } catch {}
  }

  private markSubscriptionCoverageGap(reason: string): void {
    if (!this.subscribedTokens?.size) return;
    try { this.tickRecorder?.coverageGap(reason,{activeSubscriptionCount:this.subscribedTokens.size}); } catch {}
  }

  private attachCapturedSocketFrames(cdp: CDPSession): void {
    this.gmgnSocketIds.clear();
    this.otherSocketIds.clear();
    this.unknownCaptureSocketIds ??= new Set<string>();
    this.unknownCaptureSocketIds.clear();
    this.desiredSubscriptionMints ??= new Set<string>();
    this.captureConnectionId='unknown';
    cdp.on('Network.webSocketCreated', ({requestId,url}) => {
      this.unknownCaptureSocketIds.delete(requestId);
      try {
        if (new URL(url).hostname === 'ws.gmgn.ai') {
          this.markSubscriptionCoverageGap('socket_replaced');
          if (this.subscribedTokens.size > 0) {
            this.subscribedTokens.clear();
            this.captureLifecycle('subscriptions_invalidated',{reason:'socket_replaced'});
          }
          this.gmgnSocketIds.add(requestId);
          this.captureConnectionId=requestId;
          this.captureLifecycle('socket_created',{connectionId:requestId});
          if (this.desiredSubscriptionMints.size > 0) void this.restoreDesiredSubscriptions(requestId);
          void this.ensureSmartMoneySubscribed();
        } else this.otherSocketIds.add(requestId);
      } catch { this.otherSocketIds.add(requestId); }
    });
    cdp.on('Network.webSocketClosed', ({requestId}) => {
      if (this.gmgnSocketIds.has(requestId)) {
        this.captureLifecycle('socket_closed',{connectionId:requestId});
        this.markSubscriptionCoverageGap('socket_closed');
        if (this.subscribedTokens.size > 0) {
          this.subscribedTokens.clear();
          this.captureLifecycle('subscriptions_invalidated',{reason:'socket_closed'});
        }
      }
      this.gmgnSocketIds.delete(requestId);
      this.otherSocketIds.delete(requestId);
      this.unknownCaptureSocketIds.delete(requestId);
    });
    cdp.on('Network.webSocketFrameReceived', ({requestId,response}) => {
      this.lastWsFrameReceivedAt = Date.now();
      const identified=this.gmgnSocketIds.has(requestId);
      if (!identified && !this.otherSocketIds.has(requestId) && !this.unknownCaptureSocketIds.has(requestId) && this.tickRecorder) {
        this.unknownCaptureSocketIds.add(requestId);
        try { this.tickRecorder.coverageGap('socket_origin_unverified',{requestId}); } catch {}
      }
      void this.handleIncomingWsFrame(response.payloadData,requestId,identified);
    });
  }

  private async installGmgnWebSocketHook(page: Page): Promise<void> {
    await page.addInitScript(() => {
      const OrigWS = window.WebSocket;
      (window as any).__allSockets = (window as any).__allSockets || [];
      window.WebSocket = function (...args: any[]) {
        const ws = new OrigWS(...(args as [any, any]));
        (window as any).__allSockets.push(ws);
        if (args[0] && String(args[0]).includes('ws.gmgn.ai')) {
          (window as any).__gmgnWs = ws;
        }
        return ws;
      } as any;
      window.WebSocket.prototype = OrigWS.prototype;
    });
  }

  private async restoreDesiredSubscriptions(connectionId: string): Promise<void> {
    const deadline=Date.now()+5000;
    let ready=false;
    while(Date.now()<deadline) {
      if (this.captureConnectionId!==connectionId || !this.page) return;
      ready=await this.page.evaluate(() => (window as any).__gmgnWs?.readyState===1).catch(() => false);
      if (ready) break;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    if (!ready) {
      this.tickRecorder?.coverageGap('subscription_restore_timeout',{desiredSubscriptionCount:this.desiredSubscriptionMints.size,connectionId});
      this.captureLifecycle('subscription_restore_not_ready',{connectionId,desiredSubscriptionCount:this.desiredSubscriptionMints.size});
      return;
    }
    const mints=[...this.desiredSubscriptionMints];
    this.captureLifecycle('subscription_restore_started',{connectionId,desiredSubscriptionCount:mints.length});
    for (const mint of mints) {
      if (this.captureConnectionId!==connectionId) return;
      if (this.desiredSubscriptionMints.has(mint)) await this.ensureTokenSubscribed(mint);
    }
    this.captureLifecycle('subscription_restore_completed',{connectionId,desiredSubscriptionCount:mints.length,subscribedCount:this.subscribedTokens.size});
  }

  private async refreshSolPrice(): Promise<void> {
    try {
      const res = await fetch('https://api.binance.com/api/v3/ticker/price?symbol=SOLUSDT', {
        signal: AbortSignal.timeout(3000),
      });
      const data = await res.json() as any;
      if (data && data.price) {
        this.solPriceUsd = Number(data.price);
        console.log(`[SOL PRICE] Live SOL Price: $${this.solPriceUsd.toFixed(2)} USD`);
        return;
      }
    } catch {}
    try {
      const res = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd', {
        signal: AbortSignal.timeout(3000),
      });
      const data = await res.json() as any;
      if (data?.solana?.usd) {
        this.solPriceUsd = Number(data.solana.usd);
        console.log(`[SOL PRICE] Live SOL Price (CG): $${this.solPriceUsd.toFixed(2)} USD`);
      }
    } catch {}
  }

  constructor(options: RunnerOptions = {}) {
    this.cdpEndpoint = options.cdpEndpoint || CDP_ENDPOINT;
    this.targetWallet = options.targetWallet || TARGET_WALLET;
    this.dryRun = options.dryRun || false;
    this.skipSmartMoneyRadar = Boolean(options.skipSmartMoneyRadar);
    this.label = options.label || (this.targetWallet === TARGET_WALLET ? 'WHALE-1' : `WHALE-${this.targetWallet.slice(0, 6)}`);

    if (options.dataDir) {
      this.dataDir = path.resolve(process.cwd(), options.dataDir);
      mkdirSync(this.dataDir, { recursive: true });
    }

    const initialCfg = readFollowerLiveConfig(this.dataDir);
    const stakeL1 = initialCfg.stakeUsdLane1 !== undefined ? initialCfg.stakeUsdLane1 : 0.25;
    const stakeL2 = initialCfg.stakeUsdLane2 !== undefined ? initialCfg.stakeUsdLane2 : 0.25;

    this.lane = new WalletFollowerLane({
      targetWallet: this.targetWallet,
      stakePerEntryUsd: stakeL1,
      maxCapitalExposureUsd: stakeL1 * 10,
      onlyNewTokens: true,
      positionsFilePath: path.resolve(this.dataDir, 'wallet-follower-positions.json'),
      tradesFilePath: path.resolve(this.dataDir, 'wallet-follower-trades.json'),
      eventsFilePath: path.resolve(this.dataDir, 'wallet-follower-events.json'),
    });

    this.smartDipLane = new SmartDipFollowerLane({
      targetWallet: this.targetWallet,
      stakePerTradeUsd: stakeL2,
      maxCapitalExposureUsd: stakeL2 * 10,
      positionsFilePath: path.resolve(this.dataDir, 'smart-dip-positions.json'),
      tradesFilePath: path.resolve(this.dataDir, 'smart-dip-trades.json'),
      eventsFilePath: path.resolve(this.dataDir, 'smart-dip-events.json'),
    });

    this.multiDryRunEngine = new MultiScenarioDryRunEngine(this.dataDir);

    // Radar 1 Dev Wallet: Memantau 1 dev aktif dan mendeteksi koin baru sebelum target buy
    this.devWatcher = new SingleDevWalletWatcher({ targetWallet: this.targetWallet });
    this.devWatcher.isHuntingMode = () => {
      // Smart Gating: Hanya aktif polling jika S9, S9.5, dan S10 sedang TIDAK menahan posisi terbuka (sedang kosong / hunting mode)
      return this.multiDryRunEngine.getS9OpenPositionsCount() === 0 &&
        this.multiDryRunEngine.getS95OpenPositionsCount() === 0 &&
        this.multiDryRunEngine.getS10OpenPositionsCount() === 0;
    };
    this.devWatcher.on('redeploy_detected', (evt) => {
      console.log(`\n=========================================================`);
      console.log(`🚨 [DEV-RADAR TRIGGER] Terdeteksi Pool Baru Lahir dari Dev: ${evt.symbol} [${evt.newMint.slice(0, 8)}...]`);
      console.log(`   Dev Wallet   : ${evt.devWallet}`);
      console.log(`   Tx Genesis   : ${evt.signature}`);
      console.log(`   Tipe Pool    : ${evt.isSameSymbol ? 'Pool 2 (Re-Deploy Gen-2)' : 'Pool 1 (Koin Baru)'}`);
      console.log(`   Mengeksekusi BUY Proaktif S6/S7/S8/S9/S9.5/S10 (SEBELUM Target Masuk)!`);
      console.log(`=========================================================\n`);
      this.multiDryRunEngine.handleEarlyRedeployBuy(evt);
    });

    if (!this.skipSmartMoneyRadar) {
      // Radar Smart Money Native: Memantau konvergensi multi-wallet Smart Degen di Solana
      this.smartMoneyRadar = new SmartMoneyConvergenceRadar({
        dataDir: this.dataDir,
        onConvergence: async (signal) => {
          await this.ensureTokenSubscribed(signal.mint);
          await this.multiDryRunEngine.handleSmartMoneyConvergence(signal);
        },
        onSell: (mint, event) => {
          this.multiDryRunEngine.abortPendingSmartMoneyGrace(mint, `SMART_MONEY_SELL_DUMP (${event.maker.slice(0, 6)}..)`);
          this.multiDryRunEngine.handleSmartMoneyCanaryExit(mint, event);
        }
      });
    }

    this.installScenarioActionHandler();
  }

  private observeDecision(kind: string, actionId: string | null, scenarioId: string, signal: WalletTradeSignal,
    side: 'BUY'|'SELL', reason: string, extra: Record<string,unknown> = {}): void {
    if (!this.tickRecorder || !actionId) return;
    try { this.tickRecorder.decision({kind,actionId,scenarioId,mint:signal.mint,side,reason,
      positionId:extra.positionId ?? null,originFrame:null,observedAt:Date.now(),...extra}); } catch {}
  }

  private installScenarioActionHandler(): void {
    // Preserve both AP and generic execution branches; evidence never gates them.
    this.multiDryRunEngine.onTradeAction = (action, scenarioId, signal, details) => {
      const actionId=this.tickRecorder ? randomUUID() : null;
      this.observeDecision('scenario_action',actionId,scenarioId,signal,action,details.reason,
        {positionId:details.quoteTicket?.positionId ?? null});
      if (isAp(scenarioId) && details.quoteTicket) {
        // Paper quantities never consult the real wallet; real control execution stays separate.
        const paper=this.executeApPaperAction(action,scenarioId,signal,details,actionId);
        if (actionId) void paper.then(
          ()=>this.observeDecision('paper_simulation',actionId,scenarioId,signal,action,details.reason,{positionId:details.quoteTicket?.positionId}),
          ()=>this.observeDecision('paper_simulation',actionId,scenarioId,signal,action,details.reason,{positionId:details.quoteTicket?.positionId,ok:false}));
        if (this.isScenarioAllowedForRealOrder(scenarioId,readFollowerLiveConfig(this.dataDir))) {
          void paper.then(()=>this.enqueueGmgnApiProbe({side:action,scenarioId,signal,
            stakeUsd:details.stakeUsd||5,tokens:details.tokens,priceUsd:details.priceUsd,reason:details.reason,actionId}));
        }
        return paper;
      }
      this.enqueueGmgnApiProbe({
        side: action,
        scenarioId,
        signal,
        stakeUsd: details.stakeUsd || 5.0,
        tokens: details.tokens,
        priceUsd: details.priceUsd,
        reason: details.reason,
        isReEntryCycle: details.isReEntryCycle,
        cycleIndex: details.cycleIndex,
        actionId,
      });
    };
  }

  public async start(durationSeconds: number = 0): Promise<void> {
    if (process.env.FOLLOWER_TICK_CAPTURE_ENABLED === '1') {
      this.tickRecorder = new FollowerTickRecorder({outputDir:path.join(this.dataDir,'follower-ticks'),sessionId:this.captureSessionId});
      this.captureLifecycle('capture_started');
      await this.tickRecorder.flush();
    }
    const curCfg = readFollowerLiveConfig(this.dataDir);
    const curStakeL1 = curCfg.stakeUsdLane1 !== undefined ? curCfg.stakeUsdLane1 : 0.25;
    const curStakeL2 = curCfg.stakeUsdLane2 !== undefined ? curCfg.stakeUsdLane2 : 0.25;
    const sdStatus = curCfg.smartDipEnabled ? `$${curStakeL2.toFixed(2)}/entry di Lane 2` : `Lane 2 (Smart Dip) [OFF - Fokus AP & Moonshot]`;

    console.log(`[FOLLOWER] Memulai Dedicated Wallet Follower [${this.label}]...`);
    console.log(`[FOLLOWER] Target Wallet: ${this.targetWallet}`);
    console.log(`[FOLLOWER] Data Directory: ${this.dataDir}`);
    console.log(`[FOLLOWER] Rule: Buy $${curStakeL1.toFixed(2)}/entry di Lane 1 | ${sdStatus}`);
    console.log(`[FOLLOWER] Mode: APPLE-TO-APPLE (Hanya ikut saat target mulai beli token baru dari 0)`);
    console.log(`[FOLLOWER] Chrome CDP: ${this.cdpEndpoint}`);
    if (this.dryRun) console.log(`[FOLLOWER] MODE: DRY-RUN (Tidak mengubah posisi file)`);

    this.isRunning = true;
    await this.refreshSolPrice();
    setInterval(() => this.refreshSolPrice(), 60000);
    await this.connectAndSetup();

    this.apMonitorInterval=setInterval(()=>{
      void this.pollApExitQuotes().catch(error=>console.warn('[AP-MONITOR]',String(error)));
    },AP_MONITOR_DEFAULTS.intervalMs);

    // Loop retry cepat (1.5 detik) khusus eksekusi Real Sell jika rute AMM sempat gagal/delay
    this.fastSellRetryInterval = setInterval(() => this.fastRetryPendingRealSells(), 1500);

    // Loop time-stop aktif (setiap 1 detik) khusus Skenario 7 Time-Stop (Force Exit @ 28s)
    this.timeStopInterval = setInterval(() => {
      try {
        this.multiDryRunEngine.checkTimeStopExits(28000);
      } catch {}
    }, 1000);

    if (durationSeconds > 0) {
      console.log(`[FOLLOWER] Berjalan dengan batas waktu ${durationSeconds} detik...`);
      await new Promise(r => setTimeout(r, durationSeconds * 1000));
      await this.stop();
    } else {
      // Loop heartbeat & healthcheck (dipercepat ke 2s agar DOM Table fail-safe scraper responsif)
      while (this.isRunning) {
        await new Promise(r => setTimeout(r, 2000));
        await this.performHealthcheck();
      }
    }
  }

  public async stop(): Promise<void> {
    console.log(`[FOLLOWER] Menghentikan Wallet Follower...`);
    this.isRunning = false;
    this.multiDryRunEngine?.stopResearchFocus?.();
    if(this.apMonitorInterval) clearInterval(this.apMonitorInterval);
    if (this.fastSellRetryInterval) {
      clearInterval(this.fastSellRetryInterval);
      this.fastSellRetryInterval = null;
    }
    if (this.timeStopInterval) {
      clearInterval(this.timeStopInterval);
      this.timeStopInterval = null;
    }
    if (this.devWatcher) {
      this.devWatcher.unwatch();
    }
    if (this.browser) {
      await this.browser.close().catch(() => {});
      this.browser = null;
    }
    this.captureLifecycle('capture_stopped');
    if (this.pendingRentCallbacks>0) {
      try { this.tickRecorder?.coverageGap('pending_rent_result_on_shutdown',{pending:this.pendingRentCallbacks}); } catch {}
    }
    await this.tickRecorder?.close();
    console.log(`[FOLLOWER] Stopped.`);
  }

  private async restoreWhaleTokenFocus(): Promise<void> {
    const focusPath = path.join(this.dataDir, 'whale-token-focus.json');
    let saved: any = null;
    try {
      if (existsSync(focusPath)) saved = JSON.parse(readFileSync(focusPath, 'utf8'));
    } catch {}
    if (!saved?.mint) saved = readLastJsonlRecord(path.join(this.dataDir, 'research-bundler-timeseries.jsonl'));
    if (typeof saved?.mint !== 'string' || !saved.mint) return;

    const focus = {
      mint: saved.mint,
      symbol: typeof saved.symbol === 'string' && saved.symbol ? saved.symbol : 'UNKNOWN',
      updatedAt: Date.now(),
      source: saved?.source || 'latest_research_archive',
    };
    this.whaleTokenFocus.restore(focus.mint);
    try { atomicWriteJson(focusPath, focus); } catch {}
    this.multiDryRunEngine.setResearchFocus(focus.mint, focus.symbol);
    console.log(`[WHALE TOKEN FOCUS RESTORED] ${focus.symbol} [${focus.mint.slice(0, 8)}...]`);
    await this.ensureTokenSubscribed(focus.mint);
  }

  private async connectAndSetup(): Promise<void> {
    try {
      this.browser = await chromium.connectOverCDP(this.cdpEndpoint);
      const contexts = this.browser.contexts();
      const ctx = contexts[0] || (await this.browser.newContext());

      const pages = ctx.pages();
      let targetTab = pages.find(p => p.url().includes(this.targetWallet));

      if (!targetTab) {
        console.log(`[FOLLOWER] Tab target ${this.targetWallet} belum ada, membuka tab baru...`);
        targetTab = await ctx.newPage();
        await targetTab.goto(this.walletPageUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
      } else {
        console.log(`[FOLLOWER] Menggunakan tab target yang sudah aktif: ${targetTab.url()}`);
      }

      this.page = targetTab;
      this.liveAdapter.attachPageListeners(this.page);
      this.devWatcher.setBrowserPage(this.page);
      this.multiDryRunEngine.setBrowserPage(this.page);

      // Trigger user info fetch to capture fresh Bearer Authorization header immediately
      this.page.evaluate(() => {
        fetch('/api/v1/user/info', { credentials: 'include' }).catch(() => {});
      }).catch(() => {});

      // Install the socket hook before a navigation can create a GMGN socket.
      await this.installGmgnWebSocketHook(this.page);

      // Hubungkan CDP Session untuk memantau network frames
      this.cdp = await ctx.newCDPSession(this.page);
      this.attachCapturedSocketFrames(this.cdp);
      await this.cdp.send('Network.enable');

      // Cek apakah socket __gmgnWs sudah tersambung
      const wsReady = await this.page.evaluate(() => {
        const ws = (window as any).__gmgnWs;
        return ws && ws.readyState === 1;
      });

      const captureSocketUnobserved=Boolean(this.tickRecorder && this.gmgnSocketIds.size===0);
      if (!wsReady || captureSocketUnobserved) {
        this.captureLifecycle('capture_socket_rebind_requested',{reason:wsReady ? 'socket_created_not_observed' : 'socket_not_ready'});
        console.log(`[FOLLOWER] Memastikan reload tab untuk mengikat hook WebSocket GMGN...`);
        await this.page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
        await this.page.waitForTimeout(3000);
        if (this.tickRecorder) {
          if (this.gmgnSocketIds.size > 0) {
            this.captureLifecycle('capture_socket_rebound',{connectionId:this.captureConnectionId});
          } else {
            this.tickRecorder.coverageGap('gmgn_socket_unobserved_after_rebind');
            this.captureLifecycle('capture_socket_rebind_failed');
          }
        }
      }

      console.log(`[FOLLOWER] CDP & WebSocket GMGN berhasil terhubung! Menunggu trade sinyal...`);
      await this.restoreWhaleTokenFocus();
      if (this.smartMoneyRadar) {
        await this.ensureSmartMoneySubscribed();
      }
    } catch (err: any) {
      console.error(`[FOLLOWER-ERR] Koneksi gagal: ${err?.message}`);
      if (this.isRunning) {
        console.log(`[FOLLOWER] Mencoba reconnect dalam 5 detik...`);
        await new Promise(r => setTimeout(r, 5000));
        await this.connectAndSetup();
      }
    }
  }

  private async handleIncomingWsFrame(payload: string, requestId: string | null = null, captureEligible = true): Promise<void> {
    this.lastWsFrameReceivedAt = Date.now();
    if (!payload || !payload.startsWith('{')) return;
    try {
      const msg = JSON.parse(payload);
      if (this.tickRecorder && captureEligible) {
        try {
          const sequence=++this.captureReceiveSequence;
          const ticks=extractFollowerTicksFromMessage(msg,{
            sessionId:this.captureSessionId,connectionId:requestId ?? this.captureConnectionId,
            requestId,receiveSequence:sequence,receivedAt:Date.now(),targetWallet:this.targetWallet,
          });
          for (const tick of ticks) {
            this.tickRecorder.record(tick);
            const connectionId=requestId ?? this.captureConnectionId;
            const key=`${connectionId}:${tick.channel}:${tick.mint}`;
            if (!this.captureFirstTicks.has(key)) {
              this.captureFirstTicks.add(key);
              this.captureLifecycle('first_tick_received',{channel:tick.channel,mint:tick.mint,connectionId,receiveSequence:sequence});
            }
          }
        } catch (err) { console.warn('[FOLLOWER-TICK-RECORDER] capture failed:',String(err)); }
      }

      // 1. Tangkap aktivitas Buy / Sell dari target wallet (dukung following_wallet_activity, wallet_trade_data, wallet_activity_info, wallet_token_activity)
      const isWalletChannel = msg.channel === 'following_wallet_activity' ||
        msg.channel === 'wallet_trade_data' ||
        msg.channel === 'wallet_activity_info' ||
        msg.channel === 'wallet_token_activity';

      if (isWalletChannel && Array.isArray(msg.data)) {
        for (const item of msg.data) {
          const mint = item.a || item.token_address;
          if (mint) {
            this.smartDipLane.recordTokenActivity(mint);
          }
          const maker = item.m || item.maker || item.wallet;
          if (maker === this.targetWallet || !maker) {
            console.log(`[GMGN WS RAW ITEM] [${msg.channel}] Event: ${item.s || item.e || item.action} | Keys: ${Object.keys(item).join(',')} | Raw: ${JSON.stringify(item)}`);
            await this.processWalletTradeItem(item);
          }
        }
      }

      // 1.1 Tangkap token_activity & token_activity_info_all (transaksi buy / sell umum di koin yang dipantau)
      if ((msg.channel === 'token_activity' || msg.channel === 'token_activity_info_all') && Array.isArray(msg.data)) {
        for (const act of msg.data) {
          if (act.a) {
            const action = act.e === 'buy' ? 'buy' : 'sell';
            const price = Number(act.p) || 0;
            const sol = Number(act.qa) || 0;
            this.smartDipLane.recordTokenActivity(act.a);
            this.multiDryRunEngine.recordPoolTradeActivity(act.a, action, price, sol);

            // 🛡️ ZERO-LAG DUMP PROTECTOR (Peringkat 1):
            // Cek apakah trade ini adalah SELL dari bundler, dev, atau creator!
            // act.tts = maker token tags (e.g. ['bundler', 'top_10', ...])
            // act.t = maker tags (e.g. ['dev', ...])
            // act.u = maker usd amount
            if (action === 'sell') {
              const amountUsd = Number(act.u) || (sol * (this.solPriceUsd || 140)) || 0;
              const makerTags: string[] = [];
              if (Array.isArray(act.tts)) {
                for (const t of act.tts) makerTags.push(String(t).toLowerCase());
              }
              if (Array.isArray(act.t)) {
                for (const t of act.t) makerTags.push(String(t).toLowerCase());
              }
              if (makerTags.some(t => t === 'bundler' || t === 'dev' || t === 'creator')) {
                this.multiDryRunEngine.handleBundlerOrDevDump(act.a, action, amountUsd, makerTags, price);
              }
            }
          }
        }
      }

      // 2. Tangkap update harga token_stat dari token yang sedang dipantau
      if (msg.channel === 'token_stat' && Array.isArray(msg.data)) {
        for (const stat of msg.data) {
          if (stat.a && stat.p) {
            const price = Number(stat.p) || 0;
            this.smartDipLane.recordTokenActivity(stat.a);
            this.lane.updateTokenTick(stat.a, price);
            this.multiDryRunEngine.updatePriceTick(stat.a, price);
            await this.handleSmartDipPriceTick(stat.a, price);
          }
        }
      }

      // 3. Update harga SOL jika ada
      if (msg.channel === 'major_coin_price' && Array.isArray(msg.data)) {
        for (const c of msg.data) {
          if (c.symbol === 'SOL' && c.price) {
            this.solPriceUsd = Number(c.price) || this.solPriceUsd;
          }
        }
      }

      // 4. Tangkap aktivitas Smart Money Global (smartmoney_wallet_activity)
      if (this.smartMoneyRadar && (msg.channel === 'smartmoney_wallet_activity' || msg.c === 'smartmoney_wallet_activity')) {
        this.smartMoneyRadar.ingestRawMessage(msg);
      }
    } catch {
      // payload non-json
    }
  }

  private async processWalletTradeItem(item: any): Promise<void> {
    const txHash = item.h || item.tx_hash || item.id || '';
    if (txHash && this.processedTxHashes.has(txHash)) {
      return; // Skip duplicate transaction event
    }
    if (item.id && this.processedTxHashes.has(item.id)) {
      return;
    }
    if (txHash) this.processedTxHashes.add(txHash);
    if (item.id) this.processedTxHashes.add(item.id);
    if (this.processedTxHashes.size > 3000) {
      const first = this.processedTxHashes.values().next().value;
      if (first) this.processedTxHashes.delete(first);
    }

    const mint = item.a || item.token_address || item.token?.address;
    if (!mint) return;

    const rawAction = String(item.s || item.e || item.action || item.event_type || '').toLowerCase();
    const action = (rawAction === 'buy' || rawAction === 'new_holder') ? 'buy' : 'sell';

    const isOpenOrClose = item.ooc === 1 || item.is_open_or_close === 1;
    const tokenAmount = Number(item.ta || item.ba || 0);
    const remainingHolding = Number(item.b ?? item.balance ?? 0);
    const usdAmount = Number(item.au || item.cu || 0);
    const priceUsd = Number(item.pu || item.p || 0);
    const timestamp = Number(item.ts || item.t) || Math.floor(Date.now() / 1000);

    // Deteksi First Buy resmi dari payload GMGN (ooc = 1 pada event buy, atau hba = 0)
    const isFirstBuy = action === 'buy' && (
      item.ooc === 1 ||
      item.is_open_or_close === 1 ||
      item.event_type === 'new_holder' ||
      (Number(item.hba || 0) === 0 && remainingHolding === tokenAmount && tokenAmount > 0)
    );
    const isSellAll = action === 'sell' && (
      item.ooc === 1 ||
      item.is_open_or_close === 1 ||
      item.event_type === 'sell_all' ||
      remainingHolding <= 0
    );

    const signal: WalletTradeSignal = {
      action,
      mint,
      symbol: item.bs || item.symbol || 'UNKNOWN',
      tokenName: item.bn || item.token_name || item.name || '',
      tokenAmount,
      remainingHolding,
      solAmount: Number(item.qa) || 0,
      usdAmount,
      priceUsd,
      txHash,
      timestamp,
      isOpenOrClose,
      isFirstBuy,
      pairAddress: item.pa || '',
      exchange: item.exchange || '',
      devWallet: item.ad || ''
    };

    console.log(`\n---------------------------------------------------------`);
    console.log(`[TARGET ACTIVITY] ${signal.action.toUpperCase()} ${signal.symbol} (${signal.mint.slice(0, 8)}...) | Tag: ${signal.isFirstBuy ? 'FIRST_BUY 🟢' : (signal.action === 'buy' ? 'BUY_MORE 🔵' : (isSellAll ? 'SELL_ALL 🔴' : 'PARTIAL_SELL 🟡'))}`);
    console.log(`  Amount: ${signal.tokenAmount.toLocaleString()} tokens | Remaining: ${signal.remainingHolding.toLocaleString()} tokens | OOC: ${item.ooc ?? item.is_open_or_close ?? '-'}`);
    console.log(`  Target USD: $${signal.usdAmount.toFixed(2)} | Price: $${signal.priceUsd} | Age: live`);

    if (signal.action === 'buy') {
      const targetBalanceBefore = Math.max(0, signal.remainingHolding - signal.tokenAmount);
      const startsNewFocus = signal.isFirstBuy || targetBalanceBefore <= 0.05 * signal.tokenAmount || targetBalanceBefore <= 1000;
      const changed = this.whaleTokenFocus.observeBuy(mint, startsNewFocus);
      if (changed) {
        const focus = {mint, symbol: signal.symbol, updatedAt: Date.now(), source: 'target_buy'};
        try { atomicWriteJson(path.join(this.dataDir, 'whale-token-focus.json'), focus); } catch {}
        this.multiDryRunEngine.setResearchFocus(mint, signal.symbol);
        console.log(`[WHALE TOKEN FOCUS] ${signal.symbol} [${mint.slice(0, 8)}...]`);
      }
    }

    // Keep the whale-focused mint subscribed even after all scenario positions close.
    await this.ensureTokenSubscribed(mint);

    if (signal.action === 'buy') {
      await this.handleTargetBuy(signal);
    } else {
      await this.handleTargetSell(signal);
    }
  }

  private async getTokenAgeMinutes(mint: string): Promise<{ ageMinutes: number | null; source: string; pairData?: any }> {
    // 1. Cek via DexScreener API
    try {
      const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${mint}`, {
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) {
        const data = await res.json() as any;
        const pair = data.pairs?.[0];
        if (pair?.pairCreatedAt) {
          const age = (Date.now() - pair.pairCreatedAt) / 60000;
          return { ageMinutes: age, source: 'dexscreener', pairData: pair };
        }
        if (data.pairs === null || (Array.isArray(data.pairs) && data.pairs.length === 0)) {
          return { ageMinutes: 0.5, source: 'dexscreener_unindexed_fresh' };
        }
      }
    } catch {}

    // 2. Fallback: Solana RPC Earliest Signature BlockTime
    const fallbackRpcs = [getSolanaRpcUrl(), 'https://api.mainnet-beta.solana.com'].filter(Boolean);
    for (const rpcUrl of fallbackRpcs) {
      try {
        const res = await fetch(rpcUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'getSignaturesForAddress',
            params: [mint, { limit: 100 }],
          }),
          signal: AbortSignal.timeout(2500),
        });
        if (res.ok) {
          const data = await res.json() as any;
          const sigs = data.result;
          if (Array.isArray(sigs) && sigs.length > 0) {
            const oldest = sigs[sigs.length - 1];
            if (oldest.blockTime) {
              const age = (Date.now() / 1000 - oldest.blockTime) / 60;
              return { ageMinutes: age, source: 'solana_rpc' };
            }
          }
        }
      } catch {}
    }

    return { ageMinutes: null, source: 'unknown' };
  }

  private async handleTargetBuy(signal: WalletTradeSignal): Promise<void> {
    const existing = this.lane.getPosition(signal.mint);
    let isFresh = false;
    let tokenAgeMinutes: number | null = null;
    let ageSource = 'none';

    // Periksa umur koin via DexScreener & Solana RPC
    const ageRes = await this.getTokenAgeMinutes(signal.mint);
    tokenAgeMinutes = ageRes.ageMinutes;
    ageSource = ageRes.source;

    // Jika symbol masih default TOKEN, lengkapi dari DexScreener
    if (signal.symbol === 'TOKEN' && ageRes.pairData?.baseToken?.symbol) {
      signal.symbol = ageRes.pairData.baseToken.symbol;
      signal.tokenName = ageRes.pairData.baseToken.name || '';
    }

    if (tokenAgeMinutes !== null) {
      if (tokenAgeMinutes <= 10) {
        isFresh = true;
        console.log(`[FRESH TOKEN DETECTED via ${ageSource}] Pool ${signal.symbol} baru berumur ${tokenAgeMinutes.toFixed(1)} menit (<= 10m). Lolos seleksi token baru!`);
      } else {
        console.log(`[OLD TOKEN FILTER via ${ageSource}] Pool ${signal.symbol} berumur ${tokenAgeMinutes.toFixed(1)} menit (> 10m). Ditolak (hanya boleh <= 10m).`);
      }
    } else {
      console.log(`[TOKEN AGE UNKNOWN] Umur pool ${signal.symbol} tidak dapat diverifikasi via DexScreener/RPC.`);
    }

    // Selalu sinkronkan modal stake Paper Lane 1 & Lane 2 dengan konfigurasi Auto-Buy terkini
    const liveCfg = readFollowerLiveConfig(this.dataDir);
    if (liveCfg.stakeUsdLane1) this.lane.setStakePerEntryUsd(liveCfg.stakeUsdLane1);
    if (liveCfg.stakeUsdLane2) this.smartDipLane.setStakePerTradeUsd(liveCfg.stakeUsdLane2);

    const targetBalanceBefore = Math.max(0, signal.remainingHolding - signal.tokenAmount);
    const isGroundZero = (signal.isFirstBuy === true) || (targetBalanceBefore <= 0.05 * signal.tokenAmount || targetBalanceBefore <= 1000);

    // DYNAMIC 1-DEV LOCK: Setiap kali target BUY token baru (atau belum ada radar dev aktif),
    // langsung cross-check via GMGN Creator Tag / On-chain Genesis untuk mendeteksi dev asli koin tersebut
    // dan mengecek apakah dev-nya berubah atau masih sindikat yang sama!
    const currentWatched = this.devWatcher.getActiveTarget();
    const isNewToken = !currentWatched || currentWatched.mint !== signal.mint;
    if (isNewToken) {
      this.devWatcher.watchSingleDev(signal.mint, signal.symbol, signal.devWallet).catch((err: any) => {
        console.warn(`[DEV-WATCHER-SETUP-ERR] ${err?.message}`);
      });
    }

    // Filter Anti-Pucuk (Ground-Zero Price Cap): Jika ini First Buy, harga wajib <= $0.000020
    const GROUND_ZERO_MAX_PRICE_USD = 0.000020;
    if (isGroundZero && signal.priceUsd > GROUND_ZERO_MAX_PRICE_USD) {
      console.log(`[PRICE CAP GATE] 🚫 Target First Buy pada $${signal.priceUsd.toFixed(8)} melebihi batas Ground Zero $${GROUND_ZERO_MAX_PRICE_USD.toFixed(6)}. Melewati buy (anti-pucuk)!`);
      this.multiDryRunEngine.handleTargetBuy(signal, false);
      return;
    }

    this.multiDryRunEngine.handleTargetBuy(signal, isGroundZero);

    // Aktifkan sub-second dynamic WS dan onLogs listener untuk koin High Conviction
    if (signal.usdAmount >= 1800 || (signal.solAmount && signal.solAmount >= 20)) {
      this.ensureTokenSubscribed(signal.mint).catch(() => {});
      if (signal.pairAddress) {
        try {
          const pairPk = new PublicKey(signal.pairAddress);
          const subId = this.solConnection.onLogs(pairPk, (logCtx) => {
            const logs = logCtx.logs || [];
            const isWithdraw = logs.some(l => l.includes('Withdraw') || l.includes('RemoveAllLiquidity') || l.includes('ClosePosition'));
            const isSell = logs.some(l => l.includes('Instruction: Sell'));
            const isBuy = logs.some(l => l.includes('Instruction: Buy'));
            if (isWithdraw) {
              this.multiDryRunEngine.recordPoolTradeActivity(signal.mint, 'withdraw');
            } else if (isSell) {
              this.multiDryRunEngine.recordPoolTradeActivity(signal.mint, 'sell');
            } else if (isBuy) {
              this.multiDryRunEngine.recordPoolTradeActivity(signal.mint, 'buy');
            }
          }, 'processed');
          setTimeout(() => {
            try { this.solConnection.removeOnLogsListener(subId); } catch {}
          }, 15000);
        } catch {}
      }
    }

    const evalBuy = this.lane.evaluateBuySignal(signal, { isFreshToken: isFresh, tokenAgeMinutes });
    const nowMs = signal.timestamp ? signal.timestamp * 1000 : Date.now();
    const timeWib = formatWibDate(nowMs);
    const eventId = `ev_${nowMs}_${Math.random().toString(36).slice(2, 6)}`;

    if (!evalBuy.canEnter) {
      console.log(`[FOLLOW BUY SKIP] Alasan: ${evalBuy.reason}`);
      // Evaluasi Lane 2 (Smart Dip $5)
      await this.evaluateSmartDipBuy(signal, isFresh, tokenAgeMinutes);

      // Jangan spam dashboard komparasi jika target memperdagangkan koin lama / akumulasi kedaluwarsa
      if (
        evalBuy.reason.startsWith('REJECT_PRE_EXISTING_BAG') ||
        evalBuy.reason.startsWith('REJECT_OLD_TOKEN') ||
        evalBuy.reason.startsWith('REJECT_ACCUMULATE_TOKEN_AGE')
      ) {
        return;
      }
      this.lane.appendComparisonEvent({
        id: eventId,
        timestamp: nowMs,
        timeWib,
        tokenMint: signal.mint,
        tokenSymbol: signal.symbol,
        tokenName: signal.tokenName,
        target: {
          action: 'BUY',
          tokenAmount: signal.tokenAmount,
          tokenAmountFormatted: formatAmount(signal.tokenAmount),
          usdAmount: signal.usdAmount,
          priceUsd: signal.priceUsd,
          remainingHolding: signal.remainingHolding,
          remainingHoldingFormatted: formatAmount(signal.remainingHolding),
          txHash: signal.txHash,
        },
        bot: {
          action: 'HOLD_MAX_CAP',
          entryNum: evalBuy.entryNum,
          stakeUsd: 0,
          tokensBoughtOrSold: 0,
          tokensFormatted: '0',
          executionPriceUsd: signal.priceUsd,
          positionStatus: 'OPEN',
          reason: evalBuy.reason,
        },
      });
      return;
    }

    console.log(`[FOLLOW BUY TRIGGER] Masuk Entry #${evalBuy.entryNum} dengan alokasi stake $${evalBuy.stakeUsd.toFixed(2)}...`);

    if (this.dryRun || !this.page) {
      console.log(`[DRY-RUN] Simulasi Buy $2.00 pada harga $${signal.priceUsd}`);
      const estTokens = signal.priceUsd > 0 ? evalBuy.stakeUsd / signal.priceUsd : 0;
      const pos = this.lane.recordBuyExecution(signal, evalBuy.stakeUsd, estTokens, signal.priceUsd);
      this.lane.appendComparisonEvent({
        id: eventId,
        timestamp: nowMs,
        timeWib,
        tokenMint: signal.mint,
        tokenSymbol: signal.symbol,
        tokenName: signal.tokenName,
        target: {
          action: 'BUY',
          tokenAmount: signal.tokenAmount,
          tokenAmountFormatted: formatAmount(signal.tokenAmount),
          usdAmount: signal.usdAmount,
          priceUsd: signal.priceUsd,
          remainingHolding: signal.remainingHolding,
          remainingHoldingFormatted: formatAmount(signal.remainingHolding),
          txHash: signal.txHash,
        },
        bot: {
          action: 'BUY',
          entryNum: evalBuy.entryNum,
          stakeUsd: evalBuy.stakeUsd,
          tokensBoughtOrSold: estTokens,
          tokensFormatted: formatAmount(estTokens),
          executionPriceUsd: signal.priceUsd,
          positionStatus: pos.status,
          reason: `DRY_RUN_ENTRY_${evalBuy.entryNum}`,
        },
      });
      return;
    }

    try {
      const quote = await getBrowserBuySwapRoute(
        this.page,
        signal.mint,
        DEFAULT_SWAP_WALLET,
        evalBuy.stakeUsd,
        this.solPriceUsd,
        15
      );

      if (quote.ok && quote.quote) {
        if (quote.solPriceUsd && quote.solPriceUsd > 0) {
          this.solPriceUsd = quote.solPriceUsd;
        }
        const tokensBought = Number(quote.quote.outAmount || 0) / 10 ** (quote.quote.outDecimals ?? 6);
        const actualStakeUsd = quote.quote.amountInUsd && quote.quote.amountInUsd > 0 ? quote.quote.amountInUsd : evalBuy.stakeUsd;
        const execPrice = quote.impliedPriceUsd || (tokensBought > 0 ? actualStakeUsd / tokensBought : signal.priceUsd);
        console.log(`[SWAP AMM QUOTE SUCCESSS] Diterima ${tokensBought.toLocaleString()} token ${signal.symbol} | ActualStake: $${actualStakeUsd.toFixed(2)} | Implied: $${execPrice}`);

        const pos = this.lane.recordBuyExecution(signal, actualStakeUsd, tokensBought, execPrice);
        console.log(`[POSITION UPDATED] Total Stake: $${pos.totalStakeUsd.toFixed(2)} (${pos.entryCount}/5) | Tokens: ${pos.totalTokens.toLocaleString()}`);

        this.lane.appendComparisonEvent({
          id: eventId,
          timestamp: nowMs,
          timeWib,
          tokenMint: signal.mint,
          tokenSymbol: signal.symbol,
          tokenName: signal.tokenName,
          target: {
            action: 'BUY',
            tokenAmount: signal.tokenAmount,
            tokenAmountFormatted: formatAmount(signal.tokenAmount),
            usdAmount: signal.usdAmount,
            priceUsd: signal.priceUsd,
            remainingHolding: signal.remainingHolding,
            remainingHoldingFormatted: formatAmount(signal.remainingHolding),
            txHash: signal.txHash,
          },
          bot: {
            action: 'BUY',
            entryNum: evalBuy.entryNum,
            stakeUsd: actualStakeUsd,
            tokensBoughtOrSold: tokensBought,
            tokensFormatted: formatAmount(tokensBought),
            executionPriceUsd: execPrice,
            swapAmm: {
              inAmount: quote.quote.inAmount || `${actualStakeUsd.toFixed(2)} USD`,
              outAmount: quote.quote.outAmount || `${tokensBought}`,
              exchange: quote.quote.exchange || 'Raydium/Pump',
              priceImpactPct: quote.quote.priceImpactPct || 0,
            },
            positionStatus: pos.status,
            reason: `ENTRY_${evalBuy.entryNum}`,
          },
        });

        // Real Auto-Buy Trigger untuk Lane 1 (hanya boleh masuk jika Entry #1 atau sudah pegang posisi riil)
        await this.maybeExecuteRealBuy('LANE_1', signal, execPrice, evalBuy.entryNum === 1);
      } else {
        console.warn(`[SWAP AMM QUOTE FAILED] Gagal mendapatkan quote buy swap: ${quote.error}. Dilarang fallback spot, buy dibatalkan!`);
        return;
      }
    } catch (err: any) {
      console.error(`[EXEC-BUY-ERR] ${err?.message}`);
    }

    // Update live price tick ke Lane 1 & Lane 2 setiap kali ada aktivitas buy target
    if (signal.priceUsd > 0) {
      this.lane.updateTokenTick(signal.mint, signal.priceUsd);
      await this.handleSmartDipPriceTick(signal.mint, signal.priceUsd);
    }

    // Evaluasi Lane 2 (Smart Dip $5) setelah Lane 1
    await this.evaluateSmartDipBuy(signal, isFresh, tokenAgeMinutes);
  }

  private async handleTargetSell(signal: WalletTradeSignal): Promise<void> {
    // Jalankan eksekusi 3-way dry-run scenario simulator secara paralel
    this.multiDryRunEngine.handleTargetSell(signal);

    // Update live price tick ke Lane 1 & Lane 2 setiap kali target menjual token
    if (signal.priceUsd > 0) {
      this.lane.updateTokenTick(signal.mint, signal.priceUsd);
      await this.handleSmartDipPriceTick(signal.mint, signal.priceUsd);
    }

    const evalSell = this.lane.evaluateSellSignal(signal);
    const nowMs = signal.timestamp ? signal.timestamp * 1000 : Date.now();
    const timeWib = formatWibDate(nowMs);
    const eventId = `ev_${nowMs}_${Math.random().toString(36).slice(2, 6)}`;

    if (!evalSell.canSell) {
      console.log(`[FOLLOW SELL SKIP] Alasan: ${evalSell.reason}`);
      const evalSmartSell = this.smartDipLane.evaluateTargetSellSignal(signal);
      if (evalSmartSell.shouldSell && evalSmartSell.tokensToSell > 0) {
        await this.executeSmartDipTargetExit(signal, evalSmartSell.tokensToSell, evalSmartSell.reason);
      }
      return;
    }

    console.log(`[FOLLOW SELL TRIGGER] Target Sell Ratio: ${evalSell.sellRatioPct}% | Jual ${evalSell.botTokensToSell.toLocaleString()} tokens bot... (${evalSell.isFullExit ? 'FULL EXIT' : 'PARTIAL'})`);

    if (this.dryRun || !this.page) {
      console.log(`[DRY-RUN] Simulasi Sell ${evalSell.botTokensToSell} tokens`);
      const usdReceived = evalSell.botTokensToSell * signal.priceUsd;
      const res = this.lane.recordSellExecution(signal, evalSell.botTokensToSell, usdReceived, signal.priceUsd, evalSell.isFullExit);
      if (res) {
        console.log(`[DRY-RUN EXIT] PnL: ${res.exitRecord.pnlUsd >= 0 ? '+' : ''}$${res.exitRecord.pnlUsd} (${res.exitRecord.roiPct}%)`);
        this.lane.appendComparisonEvent({
          id: eventId,
          timestamp: nowMs,
          timeWib,
          tokenMint: signal.mint,
          tokenSymbol: signal.symbol,
          tokenName: signal.tokenName,
          target: {
            action: 'SELL',
            tokenAmount: signal.tokenAmount,
            tokenAmountFormatted: formatAmount(signal.tokenAmount),
            usdAmount: signal.usdAmount,
            priceUsd: signal.priceUsd,
            remainingHolding: signal.remainingHolding,
            remainingHoldingFormatted: formatAmount(signal.remainingHolding),
            sellRatioPct: evalSell.sellRatioPct,
            txHash: signal.txHash,
          },
          bot: {
            action: 'SELL',
            tokensBoughtOrSold: evalSell.botTokensToSell,
            tokensFormatted: formatAmount(evalSell.botTokensToSell),
            executionPriceUsd: signal.priceUsd,
            pnlUsd: res.exitRecord.pnlUsd,
            roiPct: res.exitRecord.roiPct,
            isFullExit: evalSell.isFullExit,
            positionStatus: res.position.status,
            reason: `DRY_RUN_SELL_${evalSell.sellRatioPct}%`,
          },
        });
      }
      return;
    }

    try {
      const baseUnits = Math.floor(evalSell.botTokensToSell * 1_000_000).toString();
      const quote = await getBrowserSellSwapRoute(
        this.page,
        signal.mint,
        DEFAULT_SWAP_WALLET,
        baseUnits,
        6,
        15
      );

      if (quote.ok && quote.quote) {
        if (quote.solPriceUsd && quote.solPriceUsd > 0) {
          this.solPriceUsd = quote.solPriceUsd;
        }
        const usdReceived = (quote.quote.amountOutUsd && quote.quote.amountOutUsd > 0)
          ? quote.quote.amountOutUsd
          : (evalSell.botTokensToSell * (quote.impliedPriceUsd || signal.priceUsd));
        const execPrice = quote.impliedPriceUsd || (evalSell.botTokensToSell > 0 ? usdReceived / evalSell.botTokensToSell : signal.priceUsd);

        const res = this.lane.recordSellExecution(signal, evalSell.botTokensToSell, usdReceived, execPrice, evalSell.isFullExit);
        if (res) {
          console.log(`[SWAP SELL EXECUTED] UsdReceived: $${usdReceived.toFixed(2)} | Realized PnL: ${res.exitRecord.pnlUsd >= 0 ? '+' : ''}$${res.exitRecord.pnlUsd} (${res.exitRecord.roiPct}%)`);
          console.log(`[POSITION STATE] Status: ${res.position.status} | Sisa Koin: ${res.position.totalTokens.toLocaleString()}`);

          this.lane.appendComparisonEvent({
            id: eventId,
            timestamp: nowMs,
            timeWib,
            tokenMint: signal.mint,
            tokenSymbol: signal.symbol,
            tokenName: signal.tokenName,
            target: {
              action: 'SELL',
              tokenAmount: signal.tokenAmount,
              tokenAmountFormatted: formatAmount(signal.tokenAmount),
              usdAmount: signal.usdAmount,
              priceUsd: signal.priceUsd,
              remainingHolding: signal.remainingHolding,
              remainingHoldingFormatted: formatAmount(signal.remainingHolding),
              sellRatioPct: evalSell.sellRatioPct,
              txHash: signal.txHash,
            },
            bot: {
              action: 'SELL',
              tokensBoughtOrSold: evalSell.botTokensToSell,
              tokensFormatted: formatAmount(evalSell.botTokensToSell),
              executionPriceUsd: execPrice,
              swapAmm: {
                inAmount: quote.quote.inAmount || `${evalSell.botTokensToSell}`,
                outAmount: quote.quote.outAmount || `${usdReceived}`,
                exchange: quote.quote.exchange || 'Raydium/Pump',
                priceImpactPct: quote.quote.priceImpactPct || 0,
              },
              pnlUsd: res.exitRecord.pnlUsd,
              roiPct: res.exitRecord.roiPct,
              isFullExit: evalSell.isFullExit,
              positionStatus: res.position.status,
              reason: evalSell.isFullExit ? 'FULL_EXIT' : `PARTIAL_SELL_${evalSell.sellRatioPct}%`,
            },
          });

          // Real Auto-Sell Trigger untuk Lane 1 (mengikuti persis rasio jual target)
          await this.maybeExecuteRealSell('LANE_1', signal.mint, execPrice, evalSell.sellRatioPct, evalSell.isFullExit);
        }
      } else {
        console.warn(`[SWAP SELL QUOTE FAILED] Gagal route sell: ${quote.error}. Dilarang fallback spot, sell ditolak!`);
        return;
      }
    } catch (err: any) {
      console.error(`[EXEC-SELL-ERR] ${err?.message}`);
    }

    // Evaluasi Lane 2 (Smart Dip $5) Target Exit / Shadow Exit
    const evalSmartSell = this.smartDipLane.evaluateTargetSellSignal(signal);
    if (evalSmartSell.shouldSell && evalSmartSell.tokensToSell > 0) {
      await this.executeSmartDipTargetExit(signal, evalSmartSell.tokensToSell, evalSmartSell.reason);
    }
  }

  /**
   * Helper: Evaluasi BUY Lane 2 (Smart Dip $5 Stake)
   */
  private async evaluateSmartDipBuy(signal: WalletTradeSignal, isFresh: boolean, tokenAgeMinutes: number | null): Promise<void> {
    const liveCfg = readFollowerLiveConfig(this.dataDir);
    if (!liveCfg.smartDipEnabled) {
      // Lane 2 (Smart Dip) dinonaktifkan per instruksi user - fokus ke skenario AP baru dan Moonshot
      return;
    }
    if (this.inFlightBuyMints.has(signal.mint)) {
      return;
    }
    this.inFlightBuyMints.add(signal.mint);
    try {
      const liveCfg = readFollowerLiveConfig(this.dataDir);
      if (liveCfg.stakeUsdLane2) this.smartDipLane.setStakePerTradeUsd(liveCfg.stakeUsdLane2);
      this.smartDipLane.setAllowReboundBuy(liveCfg.reboundBuyEnabled ?? false);
      this.smartDipLane.setMaxCyclesPerToken(liveCfg.maxCyclesPerToken ?? 1);
      const evalSmart = this.smartDipLane.evaluateBuySignal(signal, {
        isFreshToken: isFresh,
        tokenAgeMinutes,
        allowReboundBuy: liveCfg.reboundBuyEnabled ?? false,
        maxCyclesPerToken: liveCfg.maxCyclesPerToken ?? 1,
      });
      if (!evalSmart.canBuy) {
        console.log(`[SMART DIP BUY SKIP] ${evalSmart.reason}`);
        return;
      }

      console.log(`\n=========================================================`);
      console.log(`[SMART DIP BUY TRIGGER] Eksekusi ${evalSmart.buyType} untuk ${signal.symbol} ($${evalSmart.stakeUsd.toFixed(2)})...`);
      let tokensBought = 0;
      let execPrice = signal.priceUsd;
      let actualStakeUsd = evalSmart.stakeUsd;

      if (!this.dryRun && this.page && !this.page.isClosed()) {
        const quote = await getBrowserBuySwapRoute(
          this.page,
          signal.mint,
          DEFAULT_SWAP_WALLET,
          evalSmart.stakeUsd,
          this.solPriceUsd,
          15
        );
        if (quote.ok && quote.quote) {
          tokensBought = Number(quote.quote.outAmount || 0) / 10 ** (quote.quote.outDecimals ?? 6);
          actualStakeUsd = quote.quote.amountInUsd && quote.quote.amountInUsd > 0 ? quote.quote.amountInUsd : evalSmart.stakeUsd;
          execPrice = quote.impliedPriceUsd || (tokensBought > 0 ? actualStakeUsd / tokensBought : signal.priceUsd);
        } else {
          console.warn(`[SMART DIP BUY ABORTED] Gagal route swap AMM buy (${quote.error || 'NO_QUOTE'}). Dilarang fallback spot! Entry dibatalkan.`);
          return;
        }
      } else if (this.dryRun) {
        tokensBought = actualStakeUsd / signal.priceUsd;
      } else {
        console.warn(`[SMART DIP BUY ABORTED] Browser tab tidak tersedia. Dilarang fallback spot!`);
        return;
      }

      if (tokensBought <= 0) {
        console.warn(`[SMART DIP BUY ABORTED] AMM swap outAmount 0 token. Entry dibatalkan!`);
        return;
      }

      const pos = this.smartDipLane.recordBuyExecution(signal, evalSmart.buyType, actualStakeUsd, tokensBought, execPrice);
      console.log(`[SMART DIP BUY EXECUTED] ${evalSmart.buyType} ${signal.symbol} | Stake: $${actualStakeUsd.toFixed(2)} | Tokens: ${tokensBought.toLocaleString()} @ $${execPrice}`);
      console.log(`=========================================================\n`);

      await this.ensureTokenSubscribed(signal.mint);

      const nowMs = signal.timestamp ? signal.timestamp * 1000 : Date.now();
      this.smartDipLane.appendEvent({
        id: `sd_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: nowMs,
        timeWib: formatWibDate(nowMs),
        tokenMint: signal.mint,
        tokenSymbol: signal.symbol,
        tokenName: signal.tokenName,
        action: evalSmart.buyType === 'INITIAL_BUY' ? 'BUY_INITIAL' : 'BUY_REBOUND',
        stakeOrProceedsUsd: actualStakeUsd,
        tokens: tokensBought,
        executionPriceUsd: execPrice,
        reason: evalSmart.reason,
        positionStatus: pos.status,
      });

      // Real Auto-Buy Trigger untuk Lane 2 (hanya boleh masuk jika INITIAL_BUY atau sudah pegang posisi riil)
      await this.maybeExecuteRealBuy('LANE_2', signal, execPrice, evalSmart.buyType === 'INITIAL_BUY');
    } finally {
      this.inFlightBuyMints.delete(signal.mint);
    }
  }

  /**
   * Helper: Evaluasi Price Tick Lane 2 (TP 30%-50%, TP >50%, Rebound TP 20%)
   */
  private async handleSmartDipPriceTick(mint: string, currentPrice: number): Promise<void> {
    if (this.inFlightSellMints.has(mint)) return;

    const tick = this.smartDipLane.evaluatePriceTick(mint, currentPrice);
    if (!tick.shouldSell || tick.tokensToSell <= 0) return;

    this.inFlightSellMints.add(mint);
    try {
      console.log(`\n---------------------------------------------------------`);
      console.log(`[SMART DIP TP TRIGGER] ${tick.sellType} untuk token ${mint.slice(0, 8)}... (${tick.reason})`);

      let tokensSold = tick.tokensToSell;
      let usdReceived = 0;
      let execPrice = currentPrice;
      let quote: any = null;

      if (!this.dryRun && this.page && !this.page.isClosed()) {
        const baseUnits = Math.floor(tokensSold * 1e6).toString();
        quote = await getBrowserSellSwapRoute(this.page, mint, DEFAULT_SWAP_WALLET, baseUnits, 6, 20);
        if (quote.ok && quote.quote) {
          usdReceived = quote.quote.amountOutUsd && quote.quote.amountOutUsd > 0 ? quote.quote.amountOutUsd : (tokensSold * (quote.impliedPriceUsd || currentPrice));
          execPrice = quote.impliedPriceUsd || (tokensSold > 0 ? usdReceived / tokensSold : currentPrice);
        } else if (tick.sellType === 'STAGNANT_TIMEOUT_EXIT' || (quote.error && (quote.error.includes('no route') || quote.error.includes('no external pool found') || quote.error.includes('little pool hit')))) {
          // Jika stagnant timeout atau pool AMM sudah mati/rug (misal 'no external pool found', 'no route', 'little pool hit'):
          // Likuidasi cut-loss $0 agar posisi tertutup dan tidak macet
          console.warn(`[SMART DIP TIMEOUT LIQUIDATION] Koin stagnan/rug tanpa likuiditas AMM (${quote.error}). Cut-loss posisi ditutup dengan proceeds $0.`);
          usdReceived = 0;
          execPrice = 0;
        } else {
          console.warn(`[SMART DIP SELL REJECTED] Gagal route swap AMM sell (${quote.error || 'NO_ROUTE'}). Dilarang fallback spot! Posisi tetap ditahan.`);
          return;
        }
      } else if (this.dryRun) {
        usdReceived = tokensSold * currentPrice;
      } else {
        console.warn(`[SMART DIP SELL REJECTED] Browser tab tidak tersedia. Dilarang fallback spot!`);
        return;
      }

      const isDeadPoolLiquidation = quote && quote.error && (
        quote.error.includes('no route') || 
        quote.error.includes('no external pool found') ||
        quote.error.includes('little pool hit')
      );

      if (usdReceived <= 0 && tick.sellType !== 'STAGNANT_TIMEOUT_EXIT' && !isDeadPoolLiquidation) {
        console.warn(`[SMART DIP SELL REJECTED] UsdReceived dari swap 0. Dilarang fallback spot!`);
        return;
      }

      const isFullExit = tick.sellRatioPct >= 99;
      const res = this.smartDipLane.recordSellExecution(
        mint,
        tick.sellType,
        tokensSold,
        usdReceived,
        execPrice,
        isFullExit,
        `tp_${Date.now()}`
      );

      if (res) {
        const lastExit = res.exits[res.exits.length - 1];
        console.log(`[SMART DIP SELL EXECUTED] ${tick.sellType} | UsdReceived: $${usdReceived.toFixed(2)} | PnL: ${lastExit.pnlUsd >= 0 ? '+' : ''}$${lastExit.pnlUsd} (${lastExit.roiPct}%) | Sisa Tokens: ${res.totalTokens.toLocaleString()}`);
        console.log(`---------------------------------------------------------\n`);

        const nowMs = Date.now();
        this.smartDipLane.appendEvent({
          id: `sd_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
          timestamp: nowMs,
          timeWib: formatWibDate(nowMs),
          tokenMint: mint,
          tokenSymbol: res.symbol,
          tokenName: res.tokenName,
          action: tick.sellType === 'STAGNANT_TIMEOUT_EXIT' ? 'SELL_TIMEOUT' : (tick.sellType === 'TP_OVER_50_PARTIAL_70' ? 'SELL_TP_70' : (tick.sellType === 'REBOUND_TP_20_FULL' ? 'SELL_REBOUND_TP20' : (tick.sellType === 'STOP_LOSS' ? 'SELL_STOP_LOSS' : 'SELL_TP_FULL'))),
          stakeOrProceedsUsd: usdReceived,
          tokens: tokensSold,
          executionPriceUsd: execPrice,
          pnlUsd: lastExit.pnlUsd,
          roiPct: lastExit.roiPct,
          reason: tick.reason,
          positionStatus: res.status,
        });

        // Real Auto-Sell Trigger untuk Lane 2
        await this.maybeExecuteRealSell('LANE_2', mint, execPrice);
      }
    } finally {
      this.inFlightSellMints.delete(mint);
    }
  }

  /**
   * Helper: Evaluasi Target Exit Lane 2 (Target Full Exit Safety Close / Rebound Shadow Exit)
   */
  private async executeSmartDipTargetExit(signal: WalletTradeSignal, tokensToSell: number, exitReason: string = 'TARGET_FULL_EXIT_SAFETY_CLOSE'): Promise<void> {
    console.log(`[SMART DIP SAFETY EXIT] Trigger: ${exitReason} | Menjual seluruh sisa token ${signal.symbol} (${tokensToSell.toLocaleString()})...`);
    let usdReceived = 0;
    let execPrice = signal.priceUsd;

    if (!this.dryRun && this.page && !this.page.isClosed()) {
      const baseUnits = Math.floor(tokensToSell * 1e6).toString();
      const quote = await getBrowserSellSwapRoute(this.page, signal.mint, DEFAULT_SWAP_WALLET, baseUnits, 6, 15);
      if (quote.ok && quote.quote) {
        usdReceived = quote.quote.amountOutUsd && quote.quote.amountOutUsd > 0 ? quote.quote.amountOutUsd : (tokensToSell * (quote.impliedPriceUsd || signal.priceUsd));
        execPrice = quote.impliedPriceUsd || (tokensToSell > 0 ? usdReceived / tokensToSell : signal.priceUsd);
      } else {
        console.warn(`[SMART DIP SAFETY EXIT FAILED] Gagal swap sell route: ${quote.error}. Dilarang fallback spot! Exit ditunda.`);
        return;
      }
    } else if (this.dryRun) {
      usdReceived = tokensToSell * signal.priceUsd;
    } else {
      console.warn(`[SMART DIP SAFETY EXIT FAILED] Browser tab tidak tersedia. Dilarang fallback spot!`);
      return;
    }

    if (usdReceived <= 0) {
      console.warn(`[SMART DIP SAFETY EXIT FAILED] UsdReceived 0. Dilarang fallback spot!`);
      return;
    }

    const res = this.smartDipLane.recordSellExecution(
      signal.mint,
      'TARGET_EXIT',
      tokensToSell,
      usdReceived,
      execPrice,
      true,
      signal.txHash
    );

    if (res) {
      const lastExit = res.exits[res.exits.length - 1];
      console.log(`[SMART DIP SAFETY EXIT EXECUTED] PnL: ${lastExit.pnlUsd >= 0 ? '+' : ''}$${lastExit.pnlUsd} (${lastExit.roiPct}%) | Posisi CLOSED`);
      const nowMs = Date.now();
      this.smartDipLane.appendEvent({
        id: `sd_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: nowMs,
        timeWib: formatWibDate(nowMs),
        tokenMint: signal.mint,
        tokenSymbol: signal.symbol,
        tokenName: signal.tokenName,
        action: 'SELL_TARGET_EXIT',
        stakeOrProceedsUsd: usdReceived,
        tokens: tokensToSell,
        executionPriceUsd: execPrice,
        pnlUsd: lastExit.pnlUsd,
        roiPct: lastExit.roiPct,
        reason: exitReason,
        positionStatus: res.status,
      });

      // Real Auto-Sell Trigger untuk Lane 2 (Safety Target Exit)
      await this.maybeExecuteRealSell('LANE_2', signal.mint, execPrice);
    }
  }

  private async ensureTokenSubscribed(mint: string): Promise<void> {
    if (!mint) return;
    this.desiredSubscriptionMints ??= new Set<string>();
    this.desiredSubscriptionMints.add(mint);
    if (this.subscribedTokens.has(mint) || !this.page) return;

    try {
      this.captureLifecycle('subscribe_requested',{mint});

      const sent = await this.page.evaluate(
        (targetMint) => {
          const ws = (window as any).__gmgnWs;
          if (!ws || ws.readyState !== 1) return false;

          ws.send(JSON.stringify({
            action: 'subscribe',
            channel: 'token_activity',
            f: 'w',
            id: `sub_act_${targetMint.slice(0, 8)}`,
            data: [{ chain: 'sol', addresses: targetMint }],
          }));
          ws.send(JSON.stringify({
            action: 'subscribe',
            channel: 'token_activity_info_all',
            f: 'w',
            id: `sub_act_all_${targetMint.slice(0, 8)}`,
            data: [{ chain: 'sol', addresses: targetMint }],
          }));
          ws.send(JSON.stringify({
            action: 'subscribe',
            channel: 'token_stat',
            f: 'w',
            id: `sub_stat_${targetMint.slice(0, 8)}`,
            data: [{ chain: 'sol', addresses: targetMint }],
          }));
          return true;
        },
        mint
      );

      this.captureLifecycle(sent ? 'subscribe_sent' : 'socket_not_ready',{mint,channels:['token_activity','token_activity_info_all','token_stat']});
      if (sent) {
        this.subscribedTokens.add(mint);
        console.log(`[DYNAMIC TOKEN WS] Berhasil subscribe sub-second feed untuk token: ${mint} (Total aktif: ${this.subscribedTokens.size})`);
      } else {
        try { this.tickRecorder?.coverageGap('socket_not_ready',{mint}); } catch {}
      }
    } catch (err: any) {
      this.subscribedTokens.delete(mint);
      this.captureLifecycle('subscribe_error',{mint});
      console.warn(`[DYNAMIC-SUB-WARN] Gagal subscribe token: ${err?.message}`);
    }
  }

  public async ensureSmartMoneySubscribed(): Promise<void> {
    if (!this.smartMoneyRadar || !this.page || this.page.isClosed()) return;
    try {
      const deadline = Date.now() + 10000;
      let sent = false;
      while (Date.now() < deadline && !sent) {
        if (!this.page || this.page.isClosed()) return;
        sent = await this.page.evaluate(() => {
          const ws = (window as any).__gmgnWs;
          if (!ws || ws.readyState !== 1) return false;
          ws.send(JSON.stringify({
            action: 'subscribe',
            channel: 'smartmoney_wallet_activity',
            data: [{ chain: 'sol' }],
            id: 'sub_smart_money_stream'
          }));
          return true;
        }).catch(() => false);
        if (sent) break;
        await new Promise(r => setTimeout(r, 250));
      }
      if (sent) {
        console.log('📡 [SMART MONEY RADAR] Berhasil subscribe native GMGN channel: smartmoney_wallet_activity');
      } else {
        console.warn('⚠️ [SMART MONEY RADAR WARN] Belum berhasil subscribe smartmoney_wallet_activity (timeout 10s)');
      }
    } catch (err: any) {
      console.warn(`[SMART MONEY RADAR WARN] Gagal subscribe smart money: ${err?.message}`);
    }
  }

  private async unsubscribeToken(mint: string): Promise<void> {
    if (!mint) return;
    this.desiredSubscriptionMints ??= new Set<string>();
    this.desiredSubscriptionMints.delete(mint);
    if (!this.subscribedTokens.has(mint) || !this.page) return;

    try {
      this.subscribedTokens.delete(mint);
      const sent = await this.page.evaluate(
        (targetMint) => {
          const ws = (window as any).__gmgnWs;
          if (!ws || ws.readyState !== 1) return false;

          ws.send(JSON.stringify({
            action: 'unsubscribe',
            channel: 'token_activity',
            f: 'w',
            id: `unsub_act_${targetMint.slice(0, 8)}`,
            data: [{ chain: 'sol', addresses: targetMint }],
          }));
          ws.send(JSON.stringify({
            action: 'unsubscribe',
            channel: 'token_activity_info_all',
            f: 'w',
            id: `unsub_act_all_${targetMint.slice(0, 8)}`,
            data: [{ chain: 'sol', addresses: targetMint }],
          }));
          ws.send(JSON.stringify({
            action: 'unsubscribe',
            channel: 'token_stat',
            f: 'w',
            id: `unsub_stat_${targetMint.slice(0, 8)}`,
            data: [{ chain: 'sol', addresses: targetMint }],
          }));
          return true;
        },
        mint
      );
      console.log(`[DYNAMIC TOKEN WS] Unsubscribed token: ${mint} (Sisa: ${this.subscribedTokens.size})`);
      this.captureLifecycle(sent ? 'unsubscribe_sent' : 'unsubscribe_not_ready',{mint,channels:['token_activity','token_activity_info_all','token_stat']});
    } catch { this.captureLifecycle('unsubscribe_error',{mint,error:'page_evaluate_failed'}); }
  }

  /**
   * Fast Retry Loop (setiap 1.5 detik):
   * Khusus mengeksekusi posisi riil yang order sell-nya tertunda/pending di AMM.
   */
  private async fastRetryPendingRealSells(): Promise<void> {
    if (!this.isRunning || !this.page || this.page.isClosed()) return;
    try {
      const realState = readFollowerRealState(this.dataDir);
      const pendingRealPositions = realState.positions.filter(p => REAL_ACTIVE_STATUSES.has(p.status) && p.remainingTokens > 0);
      if (pendingRealPositions.length === 0) return;

      const smartOpen = this.smartDipLane.getOpenPositions();
      for (const rp of pendingRealPositions) {
        if (rp.lane === 'LANE_2') {
          const sp = smartOpen.find(s => s.mint === rp.mint);
          // Jika posisi paper Lane 2 sudah CLOSED (karena TP >= 30% / exit), posisi riil wajib disikat sell 100%
          if (!sp || sp.status === 'CLOSED') {
            if (!this.inFlightSellMints.has(rp.mint)) {
              console.log(`[FAST SELL RETRY 1.5s] ⚡ Menjual posisi riil Lane 2 ${rp.symbol} (${rp.remainingTokens} tokens) untuk kunci profit +30%...`);
              await this.maybeExecuteRealSell('LANE_2', rp.mint, rp.exitPriceUsd || 0, 100, true);
            }
          }
        } else if (rp.lane === 'LANE_1') {
          // Lane 1: Hanya menembak ulang sell jika sinyal sell target sebelumnya sempat tertunda/gagal
          if (rp.pendingSellRatio && rp.pendingSellRatio > 0) {
            if (!this.inFlightSellMints.has(rp.mint)) {
              const isFull = rp.pendingSellRatio >= 99 || rp.remainingTokens <= 0;
              console.log(`[FAST SELL RETRY 1.5s] ⚡ Menembak ulang sell Lane 1 ${rp.symbol} (${rp.pendingSellRatio.toFixed(1)}% porsi) mengikuti sinyal target...`);
              await this.maybeExecuteRealSell('LANE_1', rp.mint, rp.exitPriceUsd || 0, rp.pendingSellRatio, isFull);
            }
          }
        } else if (rp.lane.includes('SCENARIO_13_BETA') || rp.lane.includes('S13_BETA')) {
          // S13-Beta Real Position: Cek apakah di engine S13-Beta posisi token ini sudah closed (Panic Dump triggered)
          const betaClosed = this.multiDryRunEngine.scenarios.s13_beta.closedTrades.some(t => t.mint === rp.mint);
          const beta1Closed = this.multiDryRunEngine.scenarios.s13_beta_1.closedTrades.some(t => t.mint === rp.mint);
          if (betaClosed || beta1Closed) {
            if (!this.inFlightSellMints.has(rp.mint)) {
              console.log(`[FAST SELL RETRY 1.5s] ⚡ Menjual posisi riil S13-Beta ${rp.symbol} (${rp.remainingTokens} tokens) pasca Panic Dump...`);
              this.inFlightSellMints.add(rp.mint);
              try {
                const config = readFollowerLiveConfig(this.dataDir);
                const { getOnChainTokenBalance } = await import('./solana-rent-reclaimer.mjs');
                const onChain = await getOnChainTokenBalance(rp.mint, rp.wallet);
                const units = onChain && onChain.amount && onChain.amount !== '0' ? onChain.amount : Math.floor(rp.remainingTokens * 1e6).toString();
                
                const sellRoute = await getBrowserSellSwapRoute(
                  this.page,
                  rp.mint,
                  rp.wallet,
                  units,
                  6,
                  config.sellSlippagePercent || 20,
                  5
                );
                if (sellRoute.ok && sellRoute.routeData) {
                  const submitRes = await this.liveAdapter.submitSwapOrder(this.page, {
                    side: 'SELL',
                    mint: rp.mint,
                    wallet: rp.wallet,
                    amountBaseUnits: units,
                    routeData: sellRoute.routeData,
                    config,
                    solUsd: this.solPriceUsd,
                    tokenPriceUsd: sellRoute.impliedPriceUsd || 0,
                  });
                  if (submitRes.ok) {
                    console.log(`[FAST SELL SUCCESS] ✅ Posisi riil S13-Beta ${rp.symbol} berhasil dijual 100%!`);
                    rp.status = 'CLOSED';
                    rp.updatedAt = Date.now();
                    writeFollowerRealState(this.dataDir, realState);
                    const { burnAndCloseTokenAccount } = await import('./solana-rent-reclaimer.mjs');
                    burnAndCloseTokenAccount(rp.mint).catch(() => {});
                  }
                }
              } catch (e: any) {
                console.warn(`[FAST SELL RETRY ERR] ${e?.message}`);
              } finally {
                this.inFlightSellMints.delete(rp.mint);
              }
            }
          }
        }
      }
    } catch {}
  }

  private async reloadAndRebindTab(reason: string = 'watchdog_reload'): Promise<void> {
    if (!this.page || this.page.isClosed()) {
      console.warn(`[WATCHDOG-FATAL] Tab browser tidak tersedia atau tertutup. Merestart worker agar koneksi segar...`);
      process.exit(1);
    }
    try {
      this.lastTabReloadAt = Date.now();
      console.log(`[WATCHDOG] 🔄 Memulai reload & rebind tab GMGN (${reason})...`);
      await this.page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      await this.page.waitForTimeout(3000);

      // Pastikan tab sub-menu 'Activity' terpilih
      try {
        await this.page.evaluate(() => {
          const tabs = Array.from(document.querySelectorAll('[role="tab"], button')).filter(el => (el as HTMLElement).innerText?.trim() === 'Activity');
          if (tabs.length > 0 && tabs[0].getAttribute('aria-selected') !== 'true') {
            (tabs[0] as HTMLElement).click();
          }
        });
      } catch {}

      this.lastWsFrameReceivedAt = Date.now();
      this.devWatcher.setBrowserPage(this.page);
      this.multiDryRunEngine.setBrowserPage(this.page);
      await this.ensureSmartMoneySubscribed();
      console.log(`[WATCHDOG] ✅ Reload & rebind tab selesai.`);
    } catch (err: any) {
      console.error(`[WATCHDOG-ERR] Gagal reload & rebind: ${err?.message}`);
      if (err?.message?.includes('crashed') || err?.message?.includes('Target closed') || err?.message?.includes('Session closed')) {
        console.error(`[WATCHDOG-FATAL] Tab browser mengalami CRASH / Target closed permanen. Merestart worker via systemd agar koneksi CDP kembali segar...`);
        process.exit(1);
      }
    }
  }

  private async scrapeDomTableActivity(): Promise<any[]> {
    if (!this.page || this.page.isClosed()) return [];
    try {
      const items = await this.page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('table tbody tr')).slice(0, 5);
        const results: any[] = [];
        for (const tr of rows) {
          const fiberKey = Object.keys(tr).find(k => k.startsWith('__reactFiber') || k.startsWith('__reactInternalInstance'));
          if (!fiberKey) continue;
          let fiber = (tr as any)[fiberKey];
          let record: any = null;
          while (fiber) {
            if (fiber.memoizedProps && fiber.memoizedProps.record) {
              record = fiber.memoizedProps.record;
              break;
            }
            fiber = fiber.return;
          }
          if (record) {
            results.push({
              a: record.token_address || record.a || record.token?.address || '',
              m: record.wallet_address || record.m || '',
              bs: record.base_symbol || record.bs || record.token?.symbol || 'UNKNOWN',
              bn: record.base_name || record.bn || record.token?.name || '',
              ba: record.token_amount || record.ba || '0',
              b: record.b || '0',
              qa: record.qa || '0',
              au: record.cost_usd || record.au || '0',
              pu: record.price_usd || record.pu || '0',
              e: (record.event_type || record.e || 'buy').toLowerCase(),
              h: record.tx_hash || record.h || '',
              id: record.id || '',
              si: record.si || '',
              ooc: record.is_open_or_close ?? record.ooc ?? 0,
              pa: record.pa || '',
              ad: record.ad || '',
              t: record.timestamp || record.t || Math.floor(Date.now() / 1000)
            });
          }
        }
        return results;
      });
      return items || [];
    } catch {
      return [];
    }
  }

  private async performHealthcheck(): Promise<void> {
    const now = Date.now();
    const openPositions = this.lane.getOpenPositions();

    // Watchdog: pastikan tab tetap berada di halaman target wallet
    if (!this.page || this.page.isClosed() || !this.page.url().includes(this.targetWallet)) {
      console.warn(`[WATCHDOG] ⚠️ Tab target terlepas (${this.page?.url()}). Mengarahkan kembali ke ${this.walletPageUrl}...`);
      try {
        if (!this.page || this.page.isClosed()) {
          const ctx = this.browser?.contexts()[0];
          if (ctx) this.page = await ctx.newPage();
        }
        if (this.page) {
          await this.cdp?.detach().catch(() => {});
          await this.installGmgnWebSocketHook(this.page);
          this.cdp = await this.page.context().newCDPSession(this.page);
          this.attachCapturedSocketFrames(this.cdp);
          await this.cdp.send('Network.enable');
          await this.page.goto(this.walletPageUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
          this.captureLifecycle('cdp_reconnected');
          this.markSubscriptionCoverageGap('cdp_reconnected');
          this.devWatcher.setBrowserPage(this.page);
          this.multiDryRunEngine.setBrowserPage(this.page);
          console.log(`[WATCHDOG] ✅ Berhasil merecover tab target wallet!`);
        }
      } catch (err: any) {
        console.error(`[WATCHDOG-ERR] Gagal recover tab: ${err?.message}`);
      }
    }

    // PILAR 1: Liveness Watchdog (90s Inactivity Timeout)
    const timeSinceLastWsFrame = now - this.lastWsFrameReceivedAt;
    const canReloadTab = (now - this.lastTabReloadAt) > 60000;
    if (timeSinceLastWsFrame > 90000 && canReloadTab) {
      console.warn(`\n[WATCHDOG] ⚠️ WebSocket GMGN ZOMBIE / IDLE (tidak ada frame masuk selama ${Math.round(timeSinceLastWsFrame / 1000)}s). Melakukan auto-rebind & reload tab...`);
      await this.reloadAndRebindTab('ws_zombie_timeout_90s');
    }

    // PILAR 2: Scheduled Soft-Refresh (Setiap 30 Menit saat Kas Kosong / 0 Posisi Terbuka)
    const timeSinceLastScheduledReload = now - this.lastScheduledReloadAt;
    const smartOpen = this.smartDipLane.getOpenPositions();
    const multiOpenMints = typeof this.multiDryRunEngine.getAllOpenMints === 'function' ? this.multiDryRunEngine.getAllOpenMints() : [];
    const hasAnyOpen = openPositions.length > 0 || smartOpen.length > 0 || multiOpenMints.length > 0;
    if (timeSinceLastScheduledReload > 30 * 60 * 1000 && !hasAnyOpen && canReloadTab) {
      console.log(`\n[WATCHDOG] 🔄 Scheduled Soft-Refresh 30 Menit (Kas Flat / 0 Posisi). Menyegarkan browser tab & WebSocket...`);
      await this.reloadAndRebindTab('scheduled_30m_clean');
      this.lastScheduledReloadAt = Date.now();
    }

    // PILAR 3: DOM Table Dual-Watch Scraper (Secondary Fail-Safe)
    if (this.page && !this.page.isClosed()) {
      try {
        const domItems = await this.scrapeDomTableActivity();
        if (Array.isArray(domItems) && domItems.length > 0) {
          for (const item of domItems) {
            const txKey = item.h || item.id || '';
            if (txKey && !this.processedTxHashes.has(txKey)) {
              console.log(`\n[DOM TABLE DUAL-WATCH] 🚨 Terdeteksi aktivitas whale dari DOM GMGN (Fallback Scraper)! Event: ${item.e?.toUpperCase()} ${item.bs} ($${Number(item.au).toFixed(2)}) | Tx: ${txKey.slice(0, 12)}...`);
              await this.processWalletTradeItem(item);
            }
          }
        }
      } catch {}
    }

    if (now - this.lastMtmLogAt > 30000) {
      this.lastMtmLogAt = now;
      // Cek kesehatan WebSocket di dalam tab GMGN
      try {
        if (this.page && !this.page.isClosed()) {
          const wsReady = await this.page.evaluate(() => {
            const ws = (window as any).__gmgnWs;
            return ws ? ws.readyState : -1;
          }).catch(() => -1);
          if (wsReady !== 1 && wsReady !== -1) {
            console.warn(`[WATCHDOG] ⚠️ WebSocket GMGN di tab target terputus (readyState: ${wsReady}). Merefresh tab...`);
            await this.page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
          }
        }
      } catch {}

      // Pastikan channel Smart Money stream tetap aktif tersubscribe
      if (this.smartMoneyRadar) {
        const lastSm = this.smartMoneyRadar.lastEventAt || 0;
        if (now - lastSm > 60000) {
          void this.ensureSmartMoneySubscribed();
        }
      }

      // 1. Sinkronisasi subscribe token aktif dan batch price heartbeat
      const smartOpen = this.smartDipLane.getOpenPositions();
      const gen2CooldownMints = this.multiDryRunEngine.getGen2CooldownMints();
      const multiOpenMints = typeof this.multiDryRunEngine.getAllOpenMints === 'function' ? this.multiDryRunEngine.getAllOpenMints() : [];
      const allOpenMints = mergeFocusedMints([
        ...openPositions.map(p => p.mint),
        ...smartOpen.map(p => p.mint),
        ...gen2CooldownMints,
        ...multiOpenMints,
      ], this.whaleTokenFocus.getMint());

      for (const mint of allOpenMints) {
        if (!this.subscribedTokens.has(mint)) {
          await this.ensureTokenSubscribed(mint);
        }
      }

      // Unsubscribe koin-koin lama yang posisinya sudah CLOSED di Lane 1 dan Lane 2
      // agar tidak membanjiri memory dan event loop dengan websocket tick yang tidak terpakai
      for (const subbedMint of Array.from(this.subscribedTokens)) {
        if (!allOpenMints.includes(subbedMint)) {
          await this.unsubscribeToken(subbedMint);
        }
      }

      // 2. Heartbeat batch price polling via DexScreener API (fallback 30s)
      const bestPrices = new Map<string, number>();
      if (allOpenMints.length > 0) {
        try {
          const mintsQuery = allOpenMints.slice(0, 30).join(',');
          const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${mintsQuery}`, {
            signal: AbortSignal.timeout(3000),
          });
          if (res.ok) {
            const data = await res.json() as any;
            const pairs = data.pairs || [];
            for (const pair of pairs) {
              const baseMint = pair.baseToken?.address;
              const price = parseFloat(pair.priceUsd) || 0;
              const liq = pair.liquidity?.usd || 0;
              const m5Buys = pair.txns?.m5?.buys || 0;
              const m5Sells = pair.txns?.m5?.sells || 0;

              if (baseMint && price > 0) {
                if (!bestPrices.has(baseMint) || liq > 1000) {
                  bestPrices.set(baseMint, price);
                }
                // Jika dalam 5 menit terakhir ada transaksi buy atau sell di DEX
                if (m5Buys > 0 || m5Sells > 0) {
                  this.smartDipLane.recordTokenActivity(baseMint);
                }
              }
            }

            for (const [mint, price] of bestPrices.entries()) {
              this.lane.updateTokenTick(mint, price);
              await this.handleSmartDipPriceTick(mint, price);
              this.multiDryRunEngine.updatePriceTick(mint, price);
            }
          }
        } catch {}
      }

      // 2.1 Polling harga live via AMM swap route untuk token unindexed (yang belum muncul di DexScreener)
      for (const sp of smartOpen) {
        if (!bestPrices.has(sp.mint) && this.page && !this.page.isClosed()) {
          try {
            const baseUnits = Math.floor(sp.totalTokens * 1e6).toString();
            const q = await getBrowserSellSwapRoute(this.page, sp.mint, DEFAULT_SWAP_WALLET, baseUnits, 6, 20);
            if (q.ok && q.impliedPriceUsd && q.impliedPriceUsd > 0) {
              bestPrices.set(sp.mint, q.impliedPriceUsd);
              this.lane.updateTokenTick(sp.mint, q.impliedPriceUsd);
              await this.handleSmartDipPriceTick(sp.mint, q.impliedPriceUsd);
            }
          } catch {}
        }
      }

      // 2.2 Periksa inaktivitas pasar (stagnant timeout 5m) untuk seluruh token Lane 2 yang terbuka
      // Ini memastikan token yang likuiditasnya mati/unindexed di DEX tetap dievaluasi untuk auto-sell & reclaim rent
      for (const sp of smartOpen) {
        const lastActivity = sp.lastTradeActivityAt || sp.updatedAt || (sp.openedAt * 1000);
        const inactiveMin = (Date.now() - lastActivity) / 60000;
        if (inactiveMin >= 5.0 && sp.totalTokens > 0) {
          await this.handleSmartDipPriceTick(sp.mint, sp.lastObservedPriceUsd || 0);
        }
      }

      // 2.3 Periksa inaktivitas pasar Lane 1 jika target menelantarkan koin selama >= 5 menit (300 detik)
      // Ini memastikan jika koin terkena rug-pull dan target tidak pernah sell, koin di-burn & sewa SOL di-reclaim
      try {
        const realState = readFollowerRealState(this.dataDir);
        const lane1RealOpen = realState.positions.filter(p => p.lane === 'LANE_1' && REAL_ACTIVE_STATUSES.has(p.status) && p.remainingTokens > 0);
        for (const rp of lane1RealOpen) {
          const inactiveMin = (now - (rp.updatedAt || rp.createdAt)) / 60000;
          if (inactiveMin >= 5.0 && !this.inFlightSellMints.has(rp.mint)) {
            console.log(`[LANE 1 INACTIVITY TIMEOUT 5M] Posisi riil ${rp.symbol} tidak ada aktivitas sell selama ${inactiveMin.toFixed(1)}m. Mencoba likuidasi / burn safety...`);
            await this.maybeExecuteRealSell('LANE_1', rp.mint, rp.exitPriceUsd || 0, 100, true);
          }
        }
      } catch {}

      // Auto-likuidasi posisi dry-run multi-skenario jika melebihi batas waktu maksimal 4 menit
      try {
        this.multiDryRunEngine.checkStagnantPositions(4);
        this.multiDryRunEngine.checkSafetyExits(45000, 60000);
      } catch {}

      console.log(`\n[HEARTBEAT] [${this.label}] Follower Aktif | Target: ${this.targetWallet.slice(0, 8)}... | Tab: ${this.page?.url()?.slice(0, 45)}...`);
      console.log(`--- LANE 1 (Direct Scalper $20 Pool, $2/buy) ---`);
      for (const p of openPositions) {
        const curValue = p.totalTokens * p.lastObservedPriceUsd;
        const unPnl = curValue - p.remainingCostBasisUsd;
        const roi = p.remainingCostBasisUsd > 0 ? (unPnl / p.remainingCostBasisUsd) * 100 : 0;
        console.log(`  -> ${p.symbol}: Stake $${p.remainingCostBasisUsd.toFixed(2)} (${p.entryCount}/5) | CurValue: $${curValue.toFixed(2)} | UnPnl: ${unPnl >= 0 ? '+' : ''}$${unPnl.toFixed(2)} (${roi.toFixed(1)}%)`);
      }

      const liveCfg = readFollowerLiveConfig(this.dataDir);
      const smartSum = this.smartDipLane.getSummary();
      const sdStatus = liveCfg.smartDipEnabled ? 'ACTIVE' : 'OFF (Fokus AP & Moonshot)';
      console.log(`--- LANE 2 (Smart Dip TP + Rebound) [${sdStatus}] | Invested: $${smartSum.totalCapitalInvested.toFixed(2)} | Realized: $${smartSum.totalRealizedPnlUsd.toFixed(2)} ---`);
      for (const sp of smartOpen) {
        const curValue = sp.totalTokens * sp.lastObservedPriceUsd;
        const unPnl = curValue - sp.remainingCostBasisUsd;
        const roi = sp.remainingCostBasisUsd > 0 ? (unPnl / sp.remainingCostBasisUsd) * 100 : 0;
        console.log(`  -> ${sp.symbol} [${sp.phase}]: Stake $${sp.remainingCostBasisUsd.toFixed(2)} | Tokens: ${sp.totalTokens.toLocaleString()} | Entry: $${sp.avgEntryPriceUsd} | CurPrice: $${sp.lastObservedPriceUsd} | UnPnl: ${unPnl >= 0 ? '+' : ''}$${unPnl.toFixed(2)} (${roi.toFixed(1)}%)`);
      }

      // Update Auto-Buy Readiness & Live Wallet Balance
      if (this.page && !this.page.isClosed() && (Date.now() - this.lastReadinessCheck > 15000)) {
        this.lastReadinessCheck = Date.now();
        try {
          const sess = await this.liveAdapter.detectWalletAndAuth(this.page);
          if (sess.wallet) {
            const bal = await this.liveAdapter.getWalletBalance(sess.wallet);
            let reclaimableRentSol = 0;
            let emptyAccountsCount = 0;
            try {
              const { scanEmptyTokenAccounts } = await import('./solana-rent-reclaimer.mjs');
              const { Connection } = await import('@solana/web3.js');
              const conn = new Connection('https://api.mainnet-beta.solana.com', 'confirmed');
              const scan = await scanEmptyTokenAccounts(conn, sess.wallet);
              reclaimableRentSol = scan.totalReclaimableSol;
              emptyAccountsCount = scan.emptyCount;
            } catch {}

            const state = readFollowerRealState(this.dataDir);
            state.readiness = {
              sessionReady: !!sess.wallet,
              wallet: sess.wallet,
              balanceSol: bal.balanceSol,
              solUsd: bal.solUsd || this.solPriceUsd,
              reclaimableRentSol,
              emptyAccountsCount,
              observedAt: Date.now(),
              workerPid: process.pid,
              error: bal.error,
            };
            state.updatedAt = Date.now();
            atomicWriteJson(path.join(this.dataDir, 'follower-real-state.json'), state);
          }
        } catch {}
      }
    }
  }

  /**
   * Antrekan hit API GMGN (Swap Route & Submit Order Probe) per skenario.
   * Diproses secara sekuensial (FIFO queue) agar tidak membanjiri browser page.
   */
  private apDependencies(actionId?: string | null,scenarioId?:string,signal?:WalletTradeSignal,
    side?:'BUY'|'SELL',reason?:string): ApPaperDependencies {
    const quoteBuy = async (request:ApPaperRequest) => {
      const call = (pairAddress?:string, forceBiggestPool=false) => getBrowserBuySwapRoute(this.page!,request.mint,
        DEFAULT_SWAP_WALLET,request.stakeUsd,request.solUsd,15,1,pairAddress,0,undefined,undefined,forceBiggestPool);
      const attempt = (poolSource:string,pairAddress:string|null,result:any) => ({poolSource,pairAddress,ok:!!result?.ok,error:result?.error||null});
      if (request.pairAddress) {
        const pinned=await call(request.pairAddress,false);
        const source=request.selectedPoolSource||'PINNED_POOL';
        return {...pinned,selectedPoolSource:pinned.ok?source:null,candidateAttempts:[attempt(source,request.pairAddress,pinned)]};
      }
      const biggest=await call(undefined,true);
      const attempts=[attempt('GMGN_BIGGEST_POOL',biggest?.resolvedPairAddress||null,biggest)];
      if (biggest.ok || ['PAGE_CLOSED','ABORT_TARGET_ALREADY_ENTERED'].includes(biggest.error||''))
        return {...biggest,selectedPoolSource:biggest.ok?'GMGN_BIGGEST_POOL':null,candidateAttempts:attempts};
      const whalePair=request.sourcePairAddress;
      if (!whalePair || whalePair===biggest.resolvedPairAddress)
        return {...biggest,selectedPoolSource:null,candidateAttempts:attempts};
      const whale=await call(whalePair,false);
      attempts.push(attempt('WHALE_PAIR',whalePair,whale));
      return {...whale,selectedPoolSource:whale.ok?'WHALE_PAIR':null,candidateAttempts:attempts};
    };
    const base = this.apPaperDependencies || {
      // Prefer GMGN's provider-designated pool; quote the whale's observed pair once as explicit fallback.
      buy:quoteBuy,
      sell:request=>apBrowserSellQuote(this.page,request),
      sleep:ms=>new Promise(resolve=>setTimeout(resolve,ms)),
      audit:event=>appendFileSync(path.join(this.dataDir,'ap-paper-quotes.jsonl'),JSON.stringify(event)+'\n','utf8'),
    };
    if (!actionId || !scenarioId || !signal || !side) return base;
    let probeIndex=0;
    return {
      ...base,
      buy:request=>{this.observeDecision('amm_quote_request',actionId,scenarioId,signal,'BUY',reason || '',{probeIndex:++probeIndex});return base.buy(request);},
      sell:request=>{this.observeDecision('amm_quote_request',actionId,scenarioId,signal,'SELL',reason || '',{probeIndex:++probeIndex});return base.sell(request);},
      audit:event=>{
        if (event?.type==='AP_PAPER_QUOTE') {
          const q=event.quote;
          this.observeDecision('amm_quote_result',actionId,scenarioId,signal,side,reason || '',
            {probeIndex:event.probe,positionId:event.ticket?.positionId,ok:!!q && !event.error,
              inAmountBaseUnits:q?.inAmount,outAmountBaseUnits:q?.outAmount,
              inDecimals:q?.inDecimals,outDecimals:q?.outDecimals,exchange:q?.exchange});
        }
        base.audit(event);
      },
    };
  }

  public async executeApPaperAction(action:'BUY'|'SELL',scenarioId:string,signal:WalletTradeSignal,
    details:{stakeUsd?:number;reason:string;quoteTicket?:ApQuoteTicket},actionId?:string|null):Promise<void> {
    if(!isAp(scenarioId) || !details.quoteTicket) return;
    if(action==='SELL') { await this.pollApExitQuotes();return; }
    await executeApPaperQuote(this.multiDryRunEngine,details.quoteTicket,details.stakeUsd||0,
      details.reason,this.solPriceUsd,this.apDependencies(actionId,scenarioId,signal,action,details.reason));
  }

  public async pollApExitQuotes():Promise<void> {
    this.apExitMonitor ||= new ApExitMonitor(this.multiDryRunEngine,this.apDependencies());
    await this.apExitMonitor.tick(this.solPriceUsd);
  }

  private enqueueGmgnApiProbe(item: {
    side: 'BUY' | 'SELL';
    scenarioId: string;
    signal: WalletTradeSignal;
    stakeUsd: number;
    tokens?: number;
    priceUsd: number;
    reason: string;
    isReEntryCycle?: boolean;
    cycleIndex?: number;
    actionId?: string | null;
  }): void {
    // Jika skenario ini adalah target Real Auto-Buy aktif (misal S4) atau S8 (Genesis),
    // eksekusi LANGSUNG secara paralel tanpa antre di belakang simulasi skenario lain!
    const config = readFollowerLiveConfig(this.dataDir);
    const isTargetReal = this.isScenarioAllowedForRealOrder(item.scenarioId, config);
    if (isTargetReal || item.scenarioId.includes('8') || item.scenarioId.includes('9') || item.scenarioId.includes('10') || item.scenarioId.includes('13') || item.scenarioId.includes('14') || item.scenarioId.includes('FRONTRUN')) {
      this.executeGmgnApiProbe(
        item.side,
        item.scenarioId,
        item.signal,
        item.stakeUsd,
        item.reason,
        item.tokens,
        item.isReEntryCycle,
        item.cycleIndex,
        item.actionId
      ).catch(err => console.warn(`[IMMEDIATE PROBE ERR: ${item.scenarioId}] ${err?.message}`));
      return;
    }

    this.probeQueue.push(item);
    this.processProbeQueue().catch(err => console.warn(`[PROBE QUEUE ERR] ${err?.message}`));
  }

  private async processProbeQueue(): Promise<void> {
    if (this.isProcessingProbeQueue) return;
    this.isProcessingProbeQueue = true;

    while (this.probeQueue.length > 0) {
      const item = this.probeQueue.shift()!;
      try {
        await this.executeGmgnApiProbe(
          item.side,
          item.scenarioId,
          item.signal,
          item.stakeUsd,
          item.reason,
          item.tokens,
          item.isReEntryCycle,
          item.cycleIndex,
          item.actionId
        );
      } catch (err: any) {
        console.warn(`[PROBE EXEC ERR] ${err?.message}`);
      }
    }

    this.isProcessingProbeQueue = false;
  }

  /**
   * Helper: Periksa apakah skenario diizinkan untuk eksekusi Real Auto-Buy
   * Delegates to pure autobuy-scenario-guard module for exact canonical matching.
   * S14 group uses SCENARIO_14_* prefix matching, NOT substring digit check,
   * so S4→S14 and S5→S15 collisions are impossible.
   */
  private isScenarioAllowedForRealOrder(scenarioId: string, config: any): boolean {
    return _guardIsScenarioAllowed(scenarioId, config);
  }

  /**
   * Helper: Eksekusi Hit API Nyata ke GMGN (Swap Route & Submit Order Probe)
   * Mengikuti trigger BUY dan SELL dari masing-masing 6 skenario.
   */
  private async captureAmmQuote<T>(actionId:string|null,scenarioId:string,signal:WalletTradeSignal,
    side:'BUY'|'SELL',reason:string,probeIndex:number,call:()=>Promise<T>):Promise<T> {
    this.observeDecision('amm_quote_request',actionId,scenarioId,signal,side,reason,{probeIndex});
    try {
      const result=await call();
      const route=result as any;
      this.observeDecision('amm_quote_result',actionId,scenarioId,signal,side,reason,
        {ok:route.ok===true,status:route.status,priceUsd:route.impliedPriceUsd,probeIndex,
          exchange:route.quote?.exchange ?? route.routeData?.exchange,
          inAmountBaseUnits:route.quote?.inAmount ?? route.routeData?.quote?.inAmount,
          outAmountBaseUnits:route.quote?.outAmount ?? route.routeData?.quote?.outAmount,
          inDecimals:route.quote?.inDecimals ?? route.routeData?.quote?.inDecimals,
          outDecimals:route.quote?.outDecimals ?? route.routeData?.quote?.outDecimals,
          amountInUsd:route.quote?.amountInUsd,amountOutUsd:route.quote?.amountOutUsd,
          priceImpactPct:route.quote?.priceImpactPct == null ? null : Number(route.quote.priceImpactPct)});
      return result;
    } catch(error) {
      this.observeDecision('amm_quote_result',actionId,scenarioId,signal,side,reason,{ok:false,probeIndex});
      throw error;
    }
  }

  private async executeGmgnApiProbe(
    side: 'BUY' | 'SELL',
    scenarioId: string,
    signal: WalletTradeSignal,
    stakeUsd: number = 5.0,
    reason: string = '',
    tokens?: number,
    isReEntryCycle?: boolean,
    cycleIndex?: number,
    actionId?: string | null
  ): Promise<void> {
    if (!this.page || this.page.isClosed()) {
      return;
    }

    try {
      const state = readFollowerRealState(this.dataDir);
      const wallet = state.readiness.wallet || 'F2yWctiAKCa3EDCsXUgTQfHd1r3u5VpaWsDymkDGxqt6';
      const config = readFollowerLiveConfig(this.dataDir);
      const familyStake = getScenarioStakeUsd(scenarioId, config);
      const isS14Family = Number.isFinite(familyStake);
      const realTarget = this.isScenarioAllowedForRealOrder(scenarioId, config);
      if (side === 'BUY' && isS14Family) stakeUsd = familyStake;
      // New scenario exits may only touch a real position owned by that exact engine.
      const ownedPosition = state.positions.find(p => p.mint === signal.mint && p.lane === scenarioId &&
        (p.status === 'HOLDING' || String(p.status) === 'ACTIVE'));
      if (side === 'SELL' && isS14Family && realTarget && !ownedPosition) {
        console.warn(`[AUTO-BUY SELL ABORTED] No owned real position for ${scenarioId}`);
        return;
      }

      console.log(`\n=========================================================`);
      console.log(`[GMGN SWAP ROUTE] 🎯 Cek rute ${side} [${scenarioId}] (${reason}) untuk ${signal.symbol} ($${stakeUsd.toFixed(2)})...`);

      let route: any;
      let unitsToSubmit: string = '0';

      if (side === 'BUY') {
        // Khusus Early Genesis / Dev Front-Run (S6/S7/S8/S9/S9.5/S10): Coba ulang per 1 detik (maks 5x)
        // jika kena little pool hit / jupiter has no route agar pool sempat terindeks sebelum whale masuk.
        // PENTING: Jangan pasang abortCheck isTargetEntered untuk skenario follower (S13/S13-Alpha/S13-Beta dll)
        // karena skenario follower memang baru masuk SETELAH Target Whale masuk!
        const isFrontRun = scenarioId.includes('SCENARIO_6') || scenarioId.includes('SCENARIO_7') || scenarioId.includes('SCENARIO_8') || scenarioId.includes('SCENARIO_9') || scenarioId.includes('SCENARIO_10');
        const isGenesisOrEarly = isFrontRun && (reason.includes('ENTRY_1') || reason.includes('GENESIS') || reason.includes('DEV') || scenarioId.includes('8') || scenarioId.includes('9') || scenarioId.includes('10'));
        const isBeta = scenarioId.includes('BETA');
        const maxRetries = isGenesisOrEarly ? 5 : (isBeta ? 3 : 1);
        const retryDelayMs = isBeta ? 500 : 1000;
        const maxFloorPriceUsd = isGenesisOrEarly ? 0.000020 : undefined;
        const abortCheck = isFrontRun ? (() => this.multiDryRunEngine.isTargetEntered(signal.mint)) : undefined;

        route = await this.captureAmmQuote(actionId ?? null,scenarioId,signal,side,reason,1,()=>getBrowserBuySwapRoute(
          this.page,
          signal.mint,
          wallet,
          stakeUsd,
          this.solPriceUsd,
          config.buySlippagePercent || 15,
          maxRetries,
          signal.pairAddress,
          retryDelayMs,
          abortCheck,
          maxFloorPriceUsd
        ));
      } else {
        // SELL: Pre-check saldo on-chain aktual agar akurat hingga desimal terkecil
        let units = tokens && tokens > 0 ? Math.floor(tokens * 1e6).toString() : '1000000';
        try {
          if (isS14Family && !realTarget) throw new Error('PAPER_QUOTE_USES_PAPER_TOKENS');
          const { getOnChainTokenBalance } = await import('./solana-rent-reclaimer.mjs');
          const onChain = await getOnChainTokenBalance(signal.mint, wallet);
          if (isS14Family && realTarget) {
            if (!onChain?.amount || onChain.amount === '0') throw new Error('NO_VERIFIED_REAL_TOKEN_BALANCE');
            units = scenarioSellBaseUnits(onChain.amount, reason);
            ownedPosition!.remainingBaseUnits = onChain.amount;
            ownedPosition!.remainingTokens = onChain.uiAmount;
          } else if (onChain && onChain.amount && onChain.amount !== '0') {
            const isStage1Partial = reason && reason.includes('STAGE_1_TP_50%');
            if (isStage1Partial) {
              units = (BigInt(onChain.amount) / 2n).toString();
              console.log(`[REAL SELL BALANCE PRE-CHECK] S6 STAGE 1 TP 50%: Menjual 50% saldo on-chain riil: ${units} base units`);
            } else {
              units = onChain.amount;
              console.log(`[REAL SELL BALANCE PRE-CHECK] Menggunakan 100% saldo on-chain riil: ${onChain.uiAmount} tokens (${units} base units)`);
            }
          }
        } catch (err) {
          if (isS14Family && realTarget) throw err;
        }

        route = await this.captureAmmQuote(actionId ?? null,scenarioId,signal,side,reason,1,()=>getBrowserSellSwapRoute(
          this.page,
          signal.mint,
          wallet,
          units,
          6,
          config.sellSlippagePercent || 20,
          5,
          signal.pairAddress
        ));

        // Double-Catch Auto-Recovery jika terdeteksi selisih saldo di aggregator
        if (!route.ok && route.error && route.error.includes('token balance is less than available balance')) {
          console.warn(`[DOUBLE-CATCH] Terdeteksi selisih saldo (${route.error}). Membaca ulang saldo on-chain dari blockchain...`);
          try {
            const { getOnChainTokenBalance } = await import('./solana-rent-reclaimer.mjs');
            const onChain = await getOnChainTokenBalance(signal.mint, wallet);
            if (onChain && onChain.amount && onChain.amount !== '0') {
              console.log(`[DOUBLE-CATCH] ✅ Saldo on-chain terverifikasi ulang: ${onChain.amount} base units. Menembak ulang sell route dengan pairAddress...`);
              const retryUnits = isS14Family ? scenarioSellBaseUnits(onChain.amount, reason) : onChain.amount;
              if (isS14Family && ownedPosition) {
                ownedPosition.remainingBaseUnits = onChain.amount;
                ownedPosition.remainingTokens = onChain.uiAmount;
              }
              units = retryUnits;
              route = await this.captureAmmQuote(actionId ?? null,scenarioId,signal,side,reason,2,()=>getBrowserSellSwapRoute(
                this.page,
                signal.mint,
                wallet,
                retryUnits,
                6,
                config.sellSlippagePercent || 20,
                5,
                signal.pairAddress
              ));
            }
          } catch (e: any) {
            console.warn(`[DOUBLE-CATCH-ERR] ${e?.message}`);
          }
        }
        unitsToSubmit = units;
      }

      console.log(`[GMGN ROUTE RESPONSE: ${scenarioId}] Status: ${route.status} | Ok: ${route.ok} | Latency: ${route.latencyMs}ms | Exchange: ${route.routeData?.exchange || '-'} | Msg: ${route.error || 'SUCCESS'}`);

      if (!route.ok || !route.routeData) {
        console.warn(`[GMGN API HIT ${side} ABORTED: ${scenarioId}] Route tidak ditemukan oleh AMM: ${route.error}`);
        if (side === 'BUY') {
          // Batalkan posisi di dry-run engine agar tidak menjadi posisi hantu yang menghasilkan profit palsu!
          this.multiDryRunEngine.abortScenarioBuy(scenarioId, signal.mint, route.error || 'NO_AMM_ROUTE');
        } else if (side === 'SELL') {
          // Koreksi trade di dry-run engine agar dicatat sebagai loss / gagal jual jika AMM pool mati!
          this.multiDryRunEngine.recordFailedSellExecution(scenarioId, signal.mint, route.error || 'NO_AMM_ROUTE');

          if (!isS14Family && this.isScenarioAllowedForRealOrder(scenarioId, config)) {
            try {
              const { burnAndCloseTokenAccount } = await import('./solana-rent-reclaimer.mjs');
              console.log(`[SAFETY-AUTO-RECLAIM] Rute sell tidak ada (${route.error}). Membakar sisa token & me-reclaim sewa rent SOL untuk ${signal.symbol || signal.mint}...`);
              const burnRes = await burnAndCloseTokenAccount(signal.mint);
              this.observeDecision('burn_close_result',actionId ?? null,scenarioId,signal,side,reason,
                {ok:burnRes.ok===true,hash:burnRes.tx,reclaimedSol:burnRes.reclaimedSol});
              if (burnRes.ok) {
                console.log(`[SAFETY-AUTO-RECLAIM] ✅ Berhasil burn & reclaim rent SOL: +${burnRes.reclaimedSol} SOL! Tx: ${burnRes.tx}`);
              }
            } catch (e: any) {
              console.warn(`[SAFETY-AUTO-RECLAIM-WARN] ${e?.message}`);
            }
          }
        }
        auditFollowerReal(this.dataDir, state, null, `API_PROBE_${side}_${scenarioId}_NO_ROUTE`, {
          scenarioId,
          reason,
          signal,
          route
        });
        return;
      }

      const estimatedSol = stakeUsd / (this.solPriceUsd > 0 ? this.solPriceUsd : 95.0);
      const swapRouteRequest = {
        endpoint: '/txproxy/v1/get_swap_route',
        method: 'GET',
        side,
        mint: signal.mint,
        wallet,
        inAmountBaseUnits: side === 'BUY' ? Math.floor(estimatedSol * 1e9).toString() : unitsToSubmit,
        stakeUsd: side === 'BUY' ? stakeUsd : undefined,
        slippage: side === 'BUY' ? (config.buySlippagePercent || 15) : (config.sellSlippagePercent || 20)
      };

      const swapRouteResponse = {
        status: route.status,
        ok: route.ok,
        latencyMs: route.latencyMs,
        exchange: route.routeData?.exchange,
        quote: route.routeData?.quote ? {
          inAmount: route.routeData.quote.inAmount,
          outAmount: route.routeData.quote.outAmount,
          priceImpactPct: route.routeData.quote.priceImpactPct
        } : null,
        error: route.error || null
      };

      // Cek apakah skenario ini DIIZINKAN untuk Real Order batch_order & reclaim rent
      let isRealOrderTargeted = this.isScenarioAllowedForRealOrder(scenarioId, config);
      const autobuySc = String(config.autobuyScenario || (config.enabled ? 'BOTH' : 'OFF')).toUpperCase();

      if (isRealOrderTargeted && side === 'BUY') {
        const isFrontRun = scenarioId.includes('SCENARIO_6') || scenarioId.includes('SCENARIO_7') || scenarioId.includes('SCENARIO_8') || scenarioId.includes('SCENARIO_9') || scenarioId.includes('SCENARIO_10');
        const isGenesisOrEarly = isFrontRun && (reason.includes('ENTRY_1') || reason.includes('GENESIS') || reason.includes('DEV') || scenarioId.includes('8') || scenarioId.includes('9') || scenarioId.includes('10'));
        const maxFloorPriceUsd = isGenesisOrEarly ? 0.000020 : undefined;
        if (isGenesisOrEarly && maxFloorPriceUsd && route.impliedPriceUsd && route.impliedPriceUsd > maxFloorPriceUsd) {
          console.warn(`[AUTO-BUY REAL ORDER ABORTED] 🚫 Harga swap AMM ($${route.impliedPriceUsd.toFixed(8)}) melebihi batas Ground Zero ($${maxFloorPriceUsd.toFixed(8)}). Terdeteksi harga sudah terpompa! Batal kirim order riil ke blockchain.`);
          this.multiDryRunEngine.abortScenarioBuy(scenarioId, signal.mint, `PRICE_CAP_EXCEEDED ($${route.impliedPriceUsd.toFixed(8)} > $${maxFloorPriceUsd.toFixed(8)})`);
          return;
        }

        // Cek posisi aktif riil di dompet:
        const activeHoldingPos = state.positions.find(p => p.mint === signal.mint && (p.status === 'HOLDING' || p.status === 'ACTIVE'));
        const sameMintBuysCount = state.positions.filter(p => p.mint === signal.mint).length;
        const isReEntryAllowed = Boolean(isReEntryCycle) && !activeHoldingPos && sameMintBuysCount < 5;

        if (activeHoldingPos) {
          console.warn(`[AUTO-BUY REAL ORDER ABORTED] Token ${signal.symbol} [${signal.mint.slice(0, 8)}...] sedang dalam status HOLDING aktif di real wallet! Dilarang buy akumulasi.`);
          isRealOrderTargeted = false;
        } else if (sameMintBuysCount >= 1 && !isReEntryAllowed) {
          console.warn(`[AUTO-BUY REAL ORDER ABORTED] Token ${signal.symbol} [${signal.mint.slice(0, 8)}...] sudah pernah dibeli (${sameMintBuysCount}x) dan bukan koin Gen-2 Re-Entry yang memenuhi syarat!`);
          isRealOrderTargeted = false;
        }

        const activeRealCount = state.positions.filter(p => p.status === 'HOLDING' || p.status === 'ACTIVE').length;
        if (config.maxActiveRealPositions > 0 && activeRealCount >= config.maxActiveRealPositions && !activeHoldingPos) {
          console.warn(`[AUTO-BUY REAL ORDER ABORTED] Max Active Real Positions tercapai (${activeRealCount}/${config.maxActiveRealPositions})! Melewati order riil.`);
          isRealOrderTargeted = false;
        }

        const quotaThreshold = Number(config.quotaResetAt) || 0;
        const completedBuys = state.positions.filter(p => (p.status === 'HOLDING' || p.status === 'CLOSED') && (p.createdAt || 0) >= quotaThreshold).length;
        if (config.maxBuysQuota > 0 && completedBuys >= config.maxBuysQuota) {
          console.warn(`[AUTO-BUY REAL ORDER ABORTED] Kuota Max Buys (${completedBuys}/${config.maxBuysQuota}) telah tercapai sejak reset! Mengalihkan ke mode simulasi saja...`);
          isRealOrderTargeted = false;
        }
      }

      if (!isRealOrderTargeted) {
        let finalQuote = route.routeData?.quote;
        let finalPriceUsd = route.impliedPriceUsd;

        if (side === 'BUY') {
          // Double-Swap Mechanism: Hit swap ke-2 menggantikan batch_order untuk simulasi slippage eksekusi riil
          console.log(`[DRY RUN REALISTIS: ${scenarioId}] 🔄 Menembak swap ke-2 untuk simulasi slippage riil (menggantikan batch_order)...`);
          try {
            await new Promise(r => setTimeout(r, 300));
            const isFrontRun = scenarioId.includes('SCENARIO_6') || scenarioId.includes('SCENARIO_7') || scenarioId.includes('SCENARIO_8') || scenarioId.includes('SCENARIO_9') || scenarioId.includes('SCENARIO_10');
            const isGenesisOrEarly = isFrontRun && (reason.includes('ENTRY_1') || reason.includes('GENESIS') || reason.includes('DEV') || scenarioId.includes('8') || scenarioId.includes('9') || scenarioId.includes('10'));
            const maxFloorPriceUsd = isGenesisOrEarly ? 0.000020 : undefined;
            const abortCheck = isFrontRun ? (() => this.multiDryRunEngine.isTargetEntered(signal.mint)) : undefined;
            this.observeDecision('amm_quote_request',actionId ?? null,scenarioId,signal,side,reason,{probeIndex:2});
            const route2 = await getBrowserBuySwapRoute(
              this.page,
              signal.mint,
              wallet,
              stakeUsd,
              this.solPriceUsd,
              config.buySlippagePercent || 15,
              1,
              signal.pairAddress,
              0,
              abortCheck,
              maxFloorPriceUsd
            );
            this.observeDecision('amm_quote_result',actionId ?? null,scenarioId,signal,side,reason,
              {probeIndex:2,ok:route2.ok===true,status:route2.status,priceUsd:route2.impliedPriceUsd,
                exchange:route2.quote?.exchange ?? route2.routeData?.exchange,
                inAmountBaseUnits:route2.quote?.inAmount ?? route2.routeData?.quote?.inAmount,
                outAmountBaseUnits:route2.quote?.outAmount ?? route2.routeData?.quote?.outAmount,
                inDecimals:route2.quote?.inDecimals,outDecimals:route2.quote?.outDecimals,
                amountInUsd:route2.quote?.amountInUsd,amountOutUsd:route2.quote?.amountOutUsd});
            if (route2.ok && route2.routeData?.quote) {
              finalQuote = route2.routeData.quote;
              finalPriceUsd = route2.impliedPriceUsd || (stakeUsd / (Number(finalQuote.outAmount) / 1e6));
              console.log(`[DRY RUN REALISTIS: ${scenarioId}] ✅ Swap ke-2 berhasil (${route2.routeData.exchange || '-'} | ${route2.latencyMs}ms). Harga AMM ke-2: $${finalPriceUsd?.toFixed(8)}`);
            } else if (!route2.ok) {
              console.warn(`[DRY RUN REALISTIS: ${scenarioId}] ⛔ Swap ke-2 gagal/dibatalkan (${route2.error}). Membatalkan posisi agar tidak ada posisi hantu di harga pucuk!`);
              this.multiDryRunEngine.abortScenarioBuy(scenarioId, signal.mint, route2.error || 'SWAP2_FAILED');
              return;
            }
          } catch (e: any) {
            console.warn(`[DRY-RUN-SWAP2-WARN] ${e?.message}`);
          }

          if (finalQuote && finalPriceUsd) {
            const tokensBought = Number(finalQuote.outAmount) / 1e6;
            this.multiDryRunEngine.syncRealBuyExecution(scenarioId, signal.mint, finalPriceUsd, tokensBought, stakeUsd);
          }
        } else {
          // SELL Simulation: Sinkronkan proceeds jual riil ke engine
          if (finalQuote) {
            const solOut = Number(finalQuote.outAmount) / 1e9;
            const usdReceived = solOut * (this.solPriceUsd > 0 ? this.solPriceUsd : 93.0);
            const realExitPrice = route.impliedPriceUsd || (usdReceived / (Number(finalQuote.inAmount) / 1e6));
            this.multiDryRunEngine.syncRealSellExecution(scenarioId, signal.mint, realExitPrice, usdReceived, reason);
          }
        }

        console.log(`[AUTO-BUY: SIMULASI ONLY (${scenarioId})] ⚪ Rute swap selesai dicek (${route.routeData?.exchange || '-'} | Latency ${route.latencyMs}ms).`);
        this.observeDecision('paper_simulation',actionId ?? null,scenarioId,signal,side,reason,
          {ok:true,priceUsd:side==='BUY' ? finalPriceUsd : route.impliedPriceUsd});
        console.log(`   Order nyata /mrtapi/v2/swap_batch_order & reclaim rent dilewati (Target aktif: ${autobuySc}).`);
        console.log(`=========================================================\n`);
        auditFollowerReal(this.dataDir, state, null, `SWAP_SIMULATION_${side}_${scenarioId}`, {
          scenarioId,
          reason,
          signal,
          route: { ok: route.ok, status: route.status, latencyMs: route.latencyMs, exchange: route.routeData?.exchange },
          request: { swap: swapRouteRequest, order: null },
          response: { swap: swapRouteResponse, order: { simulation: true, note: `Simulasi swap selesai. batch_order & rent reclaim dilewati karena Real Auto-Buy menargetkan ${autobuySc}.` } },
          autoBuyEnabled: false,
          activeScenarioConfig: autobuySc
        });
        return;
      }

      // Jika TARGET AKTIF: Eksekusi submitSwapOrder ke /mrtapi/v2/swap_batch_order via browser
      console.log(`[AUTO-BUY: REAL ORDER (${autobuySc})] 🟢 Menembak order swap NYATA ke GMGN API /mrtapi/v2/swap_batch_order untuk ${scenarioId}...`);
      if (side === 'BUY') {
        unitsToSubmit = route.routeData.quote?.inAmount || Math.floor(estimatedSol * 1e9).toString();
      }

      const orderSubmitRequest = {
        endpoint: '/mrtapi/v2/swap_batch_order',
        method: 'POST',
        side,
        mint: signal.mint,
        wallet,
        amountBaseUnits: unitsToSubmit,
        exchange: route.routeData?.exchange,
        tipFeeSol: config.tipFeeSol,
        priorityFeeSol: config.priorityFeeSol
      };

      // OFF during quote latency must win over the earlier routing decision.
      if (!this.isScenarioAllowedForRealOrder(scenarioId, readFollowerLiveConfig(this.dataDir))) return;
      this.observeDecision('order_submit_attempt',actionId ?? null,scenarioId,signal,side,reason);
      const submitRes = await this.liveAdapter.submitSwapOrder(this.page, {
        side,
        mint: signal.mint,
        wallet,
        amountBaseUnits: unitsToSubmit,
        routeData: route.routeData,
        config,
        solUsd: this.solPriceUsd,
        tokenPriceUsd: route.impliedPriceUsd || signal.priceUsd,
      });

      console.log(`[GMGN SUBMIT ORDER RESPONSE: ${scenarioId}] Status: ${submitRes.status} | Ok: ${submitRes.ok} | Order ID: ${submitRes.orderId || '-'} | Hash: ${submitRes.hash || '-'} | Error/Msg: ${submitRes.error || 'SUCCESS'}`);
      this.observeDecision('order_response',actionId ?? null,scenarioId,signal,side,reason,
        {ok:submitRes.ok===true,status:submitRes.status,orderId:submitRes.orderId,hash:submitRes.hash});
      console.log(`=========================================================\n`);

      // Sinkronkan SELL nyata ke engine & update state posisi riil
      if (side === 'SELL' && submitRes.ok && route.routeData?.quote) {
        const solOut = Number(route.routeData.quote.outAmount) / 1e9;
        const usdReceived = solOut * (this.solPriceUsd > 0 ? this.solPriceUsd : 93.0);
        const realExitPrice = route.impliedPriceUsd || (usdReceived / (Number(route.routeData.quote.inAmount) / 1e6));
        this.multiDryRunEngine.syncRealSellExecution(scenarioId, signal.mint, realExitPrice, usdReceived, reason);

        // Update status posisi riil menjadi CLOSED
        const curRealState = readFollowerRealState(this.dataDir);
        const targetPos = curRealState.positions.find(p => p.mint === signal.mint &&
          (!isS14Family || p.lane === scenarioId) && (p.status === 'HOLDING' || String(p.status) === 'ACTIVE'));
        if (targetPos) {
          if (isS14Family) {
            targetPos.remainingBaseUnits = ownedPosition!.remainingBaseUnits;
            targetPos.remainingTokens = ownedPosition!.remainingTokens;
            settleScenarioRealSell(targetPos, unitsToSubmit, usdReceived, realExitPrice, submitRes);
          } else {
            targetPos.status = 'CLOSED';
            targetPos.updatedAt = Date.now();
            targetPos.exitPriceUsd = realExitPrice;
            targetPos.realizedPnlUsd = usdReceived - targetPos.costBasisUsd;
            targetPos.sells.push(submitRes);
          }
          writeFollowerRealState(this.dataDir, curRealState);
        }

        // Never burn a new-family moonbag. Non-destructive reclaim below is full-exit only.
        if (!isS14Family) try {
          const { burnAndCloseTokenAccount } = await import('./solana-rent-reclaimer.mjs');
          burnAndCloseTokenAccount(signal.mint).catch(() => {});
        } catch {}

        // Jika kuota tercapai, otomatis set autobuyScenario = 'DRY_RUN' agar aman
        const quotaThreshold = Number(config.quotaResetAt) || 0;
        const totalCompleted = curRealState.positions.filter(p => p.status === 'CLOSED' && (p.createdAt || 0) >= quotaThreshold).length;
        if (config.maxBuysQuota > 0 && totalCompleted >= config.maxBuysQuota) {
          console.log(`\n=========================================================`);
          console.log(`🏁 [TEST SELESAI] Kuota 1x Test Buy Asli telah tuntas (${totalCompleted}/${config.maxBuysQuota})!`);
          console.log(`   Otomatis menonaktifkan Real Auto-Buy (autobuyScenario = 'DRY_RUN') demi keamanan.`);
          console.log(`=========================================================\n`);
          config.autobuyScenario = 'DRY_RUN';
          saveFollowerLiveConfig(this.dataDir, config);
        }
      }

      // Cek kondisi sebenarnya beli berapa angkanya (Post-Buy On-Chain Verification & Sync)
      if (side === 'BUY' && submitRes.ok) {
        const newRealPos = {
          id: `real_${signal.mint.slice(0, 8)}_${Date.now()}`,
          mint: signal.mint,
          symbol: signal.symbol,
          tokenName: signal.tokenName,
          lane: scenarioId,
          status: 'HOLDING',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          wallet,
          acquiredTokens: Number(route.routeData?.quote?.outAmount || 0) / 1e6,
          remainingTokens: Number(route.routeData?.quote?.outAmount || 0) / 1e6,
          costBasisUsd: stakeUsd,
          realizedPnlUsd: 0,
          entryPriceUsd: route.impliedPriceUsd || signal.priceUsd,
          stage1Exited: false,
          buys: [submitRes],
          sells: [] as any[],
          audit: [{ at: Date.now(), type: 'REAL_BUY_SUBMITTED', details: submitRes }],
          lastError: submitRes.error,
        };
        state.positions.unshift(newRealPos as any);
        writeFollowerRealState(this.dataDir, state);

        console.log(`[POST-BUY SYNC] ⏳ Menunggu settlement blockchain untuk verifikasi jumlah token aktual yang terbeli...`);
        setTimeout(async () => {
          try {
            const { getOnChainTokenBalance } = await import('./solana-rent-reclaimer.mjs');
            for (let attempt = 1; attempt <= 3; attempt++) {
              await new Promise(r => setTimeout(r, 2000));
              const onChain = await getOnChainTokenBalance(signal.mint, wallet);
              if (onChain && onChain.uiAmount > 0) {
                console.log(`\n=========================================================`);
                console.log(`[POST-BUY VERIFIED] ✅ Terkonfirmasi beli aktual: ${onChain.uiAmount.toLocaleString()} tokens (${onChain.amount} base units) pada mint ${signal.symbol || signal.mint}`);
                console.log(`=========================================================\n`);
                
                const realPriceUsd = (stakeUsd / onChain.uiAmount);
                this.multiDryRunEngine.syncRealBuyExecution(scenarioId, signal.mint, realPriceUsd, onChain.uiAmount, stakeUsd);

                if (isS14Family) {
                  const verifiedState = readFollowerRealState(this.dataDir);
                  const verifiedPos = verifiedState.positions.find(p => p.id === newRealPos.id);
                  if (verifiedPos) {
                    verifiedPos.remainingBaseUnits = onChain.amount;
                    verifiedPos.remainingTokens = onChain.uiAmount;
                    verifiedPos.acquiredTokens = onChain.uiAmount;
                    verifiedPos.entryPriceUsd = realPriceUsd;
                    writeFollowerRealState(this.dataDir, verifiedState);
                  }
                }
                auditFollowerReal(this.dataDir, readFollowerRealState(this.dataDir), null, `POST_BUY_VERIFIED_${scenarioId}`, {
                  scenarioId,
                  mint: signal.mint,
                  symbol: signal.symbol,
                  actualTokens: onChain.uiAmount,
                  actualBaseUnits: onChain.amount,
                  stakeUsd
                });
                break;
              }
            }
          } catch (e: any) {
            console.warn(`[POST-BUY-SYNC-ERR] ${e?.message}`);
          }
        }, 1500);
      }

      // Auto-reclaim rent SOL setelah SELL berhasil (hanya pada full exit, bukan partial Stage 1 TP)
      if (side === 'SELL' && submitRes.ok && (!reason || !reason.includes('STAGE_1_TP_50%'))) {
        if (this.tickRecorder) this.pendingRentCallbacks++;
        setTimeout(async () => {
          try {
            const { reclaimRentForMint } = await import('./solana-rent-reclaimer.mjs');
            console.log(`[AUTO-RECLAIM-RENT] Memeriksa akun kosong untuk reclaim rent token ${signal.symbol || signal.mint}...`);
            const reclaimRes = await reclaimRentForMint(signal.mint);
            this.observeDecision('rent_result',actionId ?? null,scenarioId,signal,side,reason,
              {ok:reclaimRes.ok===true,reclaimedSol:reclaimRes.reclaimedSol,hash:reclaimRes.signatures?.[0]});
            if (reclaimRes.ok && reclaimRes.reclaimedSol > 0) {
              console.log(`[AUTO-RECLAIM-RENT] ✅ Berhasil me-reclaim +${reclaimRes.reclaimedSol.toFixed(6)} SOL untuk mint ${signal.symbol || signal.mint}! Tx: ${reclaimRes.signatures?.[0]}`);
            }
          } catch (err: any) {
            console.warn(`[AUTO-RECLAIM-RENT-WARN] ${err?.message}`);
          } finally {
            if (this.tickRecorder) this.pendingRentCallbacks=Math.max(0,this.pendingRentCallbacks-1);
          }
        }, 4000);
      }

      // Audit log ke follower-real-ledger.jsonl
      auditFollowerReal(this.dataDir, readFollowerRealState(this.dataDir), null, `API_PROBE_${side}_${scenarioId}`, {
        scenarioId,
        reason,
        signal,
        route: { ok: route.ok, status: route.status, latencyMs: route.latencyMs, exchange: route.routeData?.exchange },
        submit: submitRes,
        request: { swap: swapRouteRequest, order: orderSubmitRequest },
        response: { swap: swapRouteResponse, order: submitRes }
      });
    } catch (err: any) {
      this.observeDecision('probe_error',actionId ?? null,scenarioId,signal,side,reason,{ok:false});
      console.error(`[GMGN API HIT ERR: ${scenarioId}] ${err?.message}`);
    }
  }

  /**
   * Helper: Eksekusi Real Auto-Buy on-chain jika diizinkan oleh safety gates.
   */
  private async maybeExecuteRealBuy(
    lane: 'LANE_1' | 'LANE_2',
    signal: WalletTradeSignal,
    tokenPriceUsd: number,
    isInitialEntry: boolean = true
  ): Promise<void> {
    try {
      const config = readFollowerLiveConfig(this.dataDir);
      if (!config.enabled) return;

      // Jika autobuyScenario aktif (S4, S6, atau BOTH), maka eksekusi nyata ditangani oleh scenario engine, bukan legacy lane
      if (config.autobuyScenario && config.autobuyScenario !== 'OFF') {
        return;
      }

      const laneAllowed = config.activeLane === 'BOTH' || config.activeLane === lane;
      if (!laneAllowed) {
        console.log(`[REAL AUTO-BUY SKIP] Lane ${lane} tidak diizinkan oleh config (Active: ${config.activeLane})`);
        return;
      }

      let state = readFollowerRealState(this.dataDir);
      if (!state.readiness.sessionReady || !state.readiness.wallet) {
        console.warn(`[REAL AUTO-BUY SKIP] Wallet GMGN belum siap atau belum terdeteksi`);
        return;
      }

      // Pastikan hanya masuk dari awal (Initial Entry / Token Baru dari 0), bukan koin yang sedang jalan di tengah
      const existingRealPos = state.positions.find(p => p.mint === signal.mint && p.lane === lane && REAL_ACTIVE_STATUSES.has(p.status));

      if (lane === 'LANE_2') {
        if (existingRealPos && !config.reboundBuyEnabled) {
          console.log(`[REAL AUTO-BUY SKIP] Rebound Buy dimatikan oleh config (reboundBuyEnabled: false)`);
          return;
        }

        // Validasi Entry Lane 2:
        if (!isInitialEntry) {
          // Ini adalah sinyal REBOUND BUY
          if (!config.reboundBuyEnabled) {
            console.log(`[REAL AUTO-BUY SKIP] Rebound Buy dimatikan oleh config`);
            return;
          }
          // Pastikan kita memang memegang token ini di Initial Buy dan baru saja exit (bukan token asing acak di tengah jalan)
          const recentClosedPos = state.positions.find(p => p.mint === signal.mint && p.lane === lane && p.status === 'CLOSED');
          if (!recentClosedPos && !existingRealPos) {
            console.log(`[REAL AUTO-BUY SKIP] Bukan token siklus kita. Rebound hanya diizinkan untuk token yang pernah lolos Initial Buy kita!`);
            return;
          }
        } else {
          // Ini adalah sinyal INITIAL BUY (Token Baru)
          if (existingRealPos) {
            console.log(`[REAL AUTO-BUY SKIP] Token ${signal.symbol} sudah memiliki posisi riil aktif di ${lane}`);
            return;
          }
          const targetBalanceBefore = Math.max(0, signal.remainingHolding - signal.tokenAmount);
          const isTrueGroundZero = (signal.isFirstBuy === true) || (targetBalanceBefore <= 0.05 * signal.tokenAmount || targetBalanceBefore <= 1000);
          if (signal.isFirstBuy === false || !isTrueGroundZero) {
            console.log(`[REAL AUTO-BUY SKIP] Dilarang masuk di tengah jalan (mid-flight entry) pada token ${signal.symbol} di Lane 2! (Target held: ${Math.round(targetBalanceBefore).toLocaleString()} tokens | isFirstBuy: ${signal.isFirstBuy ?? 'unknown'})`);
            return;
          }
          // Check Max Cycles per Token (default 1 siklus per koin seumur hidup)
          const maxCycles = config.maxCyclesPerToken ?? 1;
          const closedRealCount = state.positions.filter(p => p.mint === signal.mint && p.lane === lane && p.status === 'CLOSED').length;
          if (closedRealCount >= maxCycles) {
            console.log(`[REAL AUTO-BUY SKIP] Max Cycles tercapai untuk ${signal.symbol} (${closedRealCount}/${maxCycles}). Dilarang membuka siklus baru pada koin yang sama!`);
            return;
          }
        }
      } else if (lane === 'LANE_1') {
        // Lane 1: Direct Pure Copy-Trading (Bebas Siklus / Unlimited Cycles per token, TANPA Akumulasi)
        if (existingRealPos) {
          console.log(`[REAL AUTO-BUY SKIP] Token ${signal.symbol} sudah di-hold di Lane 1. Dilarang akumulasi buy (maksimal 1x buy per koin)!`);
          return;
        } else {
          // Safety Gate Berlapis: DILARANG masuk di tengah jalan (wajib Initial Entry dari saldo 0 Ground Zero & First Buy)
          const targetBalanceBefore = Math.max(0, signal.remainingHolding - signal.tokenAmount);
          const isTrueGroundZero = (signal.isFirstBuy === true) || (targetBalanceBefore <= 0.05 * signal.tokenAmount || targetBalanceBefore <= 1000);
          if (!isInitialEntry || signal.isFirstBuy === false || !isTrueGroundZero) {
            console.log(`[REAL AUTO-BUY SKIP] Dilarang masuk di tengah jalan (mid-flight entry) pada token ${signal.symbol} yang sedang running! (Target held: ${Math.round(targetBalanceBefore).toLocaleString()} tokens | isFirstBuy: ${signal.isFirstBuy ?? 'unknown'})`);
            return;
          }
          // Siklus baru diizinkan tanpa batas (unlimited cycles) di Lane 1 selama dimulai dari awal Ground Zero
          console.log(`[LANE 1 UNLIMITED CYCLE] Token ${signal.symbol} membuka siklus baru dari awal (Ground Zero) mengikuti buy target.`);
        }
      }

      // Check Kuota Max Buys: Hanya berlaku untuk LANE_2 (Lane 1 murni bebas kuota / unlimited follower)
      if (lane === 'LANE_2') {
        const completedCount = getCompletedRealBuysCount(state, config, 'LANE_2');
        if (config.maxBuysQuota > 0 && completedCount >= config.maxBuysQuota) {
          console.warn(`[REAL AUTO-BUY SKIP] Kuota Max Buys Lane 2 tercapai (${completedCount}/${config.maxBuysQuota})`);
          return;
        }
      }

      // Rotasi Modal / Target Migration:
      // Jika target membeli koin baru, sedangkan bot masih memegang koin lama di lane ini:
      // Langsung likuidasi 100% koin lama agar modal SOL kembali ke kas dan slot posisi terbebaskan!
      const otherActivePositions = state.positions.filter(p => p.lane === lane && REAL_ACTIVE_STATUSES.has(p.status) && p.mint !== signal.mint);
      if (otherActivePositions.length > 0 && !existingRealPos) {
        console.log(`\n=========================================================`);
        console.log(`[CAPITAL ROTATION] 🔄 Target berpindah membeli koin baru ${signal.symbol}!`);
        console.log(`[CAPITAL ROTATION] Melikuidasi 100% posisi lama (${otherActivePositions.map(p => p.symbol).join(', ')}) agar kas SOL & slot posisi bebas untuk koin baru...`);
        console.log(`=========================================================\n`);

        for (const oldPos of otherActivePositions) {
          try {
            await this.maybeExecuteRealSell(lane, oldPos.mint, oldPos.exitPriceUsd || 0, 100, true, true /* forceEmergencyClose */);
          } catch (e: any) {
            console.warn(`[CAPITAL-ROTATION-SELL-ERR] ${oldPos.symbol}: ${e?.message}`);
          }
        }

        // Beri jeda 1.5 detik agar transaksi sell / reclaim rent selesai on-chain dan sinkronkan state
        await new Promise(r => setTimeout(r, 1500));
        state = readFollowerRealState(this.dataDir);
      }

      // Check Active Real Positions (Diisolasi per masing-masing lane)
      const activePositions = state.positions.filter(p => p.lane === lane && REAL_ACTIVE_STATUSES.has(p.status));
      if (activePositions.length >= config.maxActiveRealPositions && !existingRealPos) {
        console.warn(`[REAL AUTO-BUY SKIP] Max Active Real Positions ${lane} tercapai (${activePositions.length}/${config.maxActiveRealPositions})`);
        return;
      }

      let realStakeUsd = lane === 'LANE_1' ? config.stakeUsdLane1 : config.stakeUsdLane2;
      const estimatedSolNeeded = realStakeUsd / (this.solPriceUsd > 0 ? this.solPriceUsd : 100);
      const availableSol = (state.readiness.balanceSol ?? 0) - config.minSolReserve;

      // Dynamic Stake Safety: Jika kas SOL sedikit di bawah nominal stake tapi masih cukup (> 0.003 SOL / ~$0.30 USD),
      // adaptif gunakan modal maksimum yang aman agar bot tidak terhenti akibat selisih kecil!
      if (availableSol > 0.003 && state.readiness.balanceSol !== null && state.readiness.balanceSol < (estimatedSolNeeded + config.minSolReserve)) {
        const maxAffordableUsd = availableSol * (this.solPriceUsd > 0 ? this.solPriceUsd : 100);
        console.log(`[DYNAMIC STAKE] Menyesuaikan modal beli dari $${realStakeUsd.toFixed(2)} menjadi $${maxAffordableUsd.toFixed(2)} sesuai kas tersedia (${state.readiness.balanceSol.toFixed(6)} SOL)...`);
        realStakeUsd = Math.max(0.25, Math.floor(maxAffordableUsd * 100) / 100);
      } else if (state.readiness.balanceSol === null || state.readiness.balanceSol < (estimatedSolNeeded + config.minSolReserve)) {
        console.warn(`[REAL AUTO-BUY SKIP] Saldo SOL (${state.readiness.balanceSol ?? 0} SOL) kurang dari modal (${estimatedSolNeeded.toFixed(4)}) + cadangan gas (${config.minSolReserve} SOL)`);
        return;
      }

      if (!this.page || this.page.isClosed()) return;

      console.log(`\n=========================================================`);
      console.log(`[REAL AUTO-BUY TRIGGER] 🚀 Mengambil route quote & kirim Real Swap BUY untuk ${signal.symbol} ($${realStakeUsd.toFixed(2)}) di ${lane}...`);

      const realQuote = await getBrowserBuySwapRoute(
        this.page,
        signal.mint,
        state.readiness.wallet,
        realStakeUsd,
        this.solPriceUsd,
        config.buySlippagePercent
      );

      if (!realQuote.ok || !realQuote.quote || !realQuote.routeData) {
        console.warn(`[REAL AUTO-BUY ABORTED] Gagal route swap AMM buy ($${realStakeUsd}): ${realQuote.error}`);
        return;
      }

      const res = await this.liveAdapter.submitSwapOrder(this.page, {
        side: 'BUY',
        mint: signal.mint,
        wallet: state.readiness.wallet,
        amountBaseUnits: realQuote.routeData.quote.inAmount || Math.floor(estimatedSolNeeded * 1e9).toString(),
        routeData: realQuote.routeData,
        config,
        solUsd: this.solPriceUsd,
        tokenPriceUsd: realQuote.impliedPriceUsd || tokenPriceUsd,
      });

      const posId = generateFollowerPositionId(signal.mint, lane, Date.now());
      const tokensAcquired = Number(realQuote.quote.outAmount || 0) / 10 ** (realQuote.quote.outDecimals ?? 6);

      const newOrder = {
        side: 'BUY' as const,
        lane,
        submittedAt: Date.now(),
        status: (res.ok ? 'CONFIRMED' : 'FAILED') as const,
        orderId: res.orderId,
        hash: res.hash,
        stakeUsd: realStakeUsd,
        tokenAmount: realQuote.quote.outAmount || '0',
        decimals: realQuote.quote.outDecimals ?? 6,
        solUsd: this.solPriceUsd,
        confirmedAt: res.ok ? Date.now() : undefined,
        error: res.error,
      };

      if (existingRealPos) {
        existingRealPos.acquiredTokens += tokensAcquired;
        existingRealPos.remainingTokens += tokensAcquired;
        const currentUnits = BigInt(existingRealPos.remainingBaseUnits || '0');
        const addedUnits = BigInt(newOrder.tokenAmount || '0');
        existingRealPos.remainingBaseUnits = (currentUnits + addedUnits).toString();
        existingRealPos.costBasisUsd += realStakeUsd;
        existingRealPos.updatedAt = Date.now();
        if (res.ok) existingRealPos.status = 'HOLDING';
        existingRealPos.buys.push(newOrder);
        if (lane === 'LANE_1') existingRealPos.stage1Exited = false;
        auditFollowerReal(this.dataDir, state, existingRealPos, lane === 'LANE_1' ? 'REAL_ACCUMULATE_BUY' : 'REAL_REBOUND_BUY', { signal, res });
      } else {
        const realPos: FollowerRealPosition = {
          id: posId,
          mint: signal.mint,
          symbol: signal.symbol,
          lane,
          status: res.ok ? 'HOLDING' : 'FAILED',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          wallet: state.readiness.wallet,
          acquiredTokens: tokensAcquired,
          remainingTokens: tokensAcquired,
          costBasisUsd: realStakeUsd,
          realizedPnlUsd: 0,
          entryPriceUsd: realQuote.impliedPriceUsd || tokenPriceUsd,
          stage1Exited: false,
          buys: [newOrder],
          sells: [],
          audit: [{ at: Date.now(), type: 'REAL_BUY_SUBMITTED', details: res }],
          lastError: res.error,
        };
        state.positions.unshift(realPos);
        auditFollowerReal(this.dataDir, state, realPos, 'REAL_BUY', { signal, res });
      }

      console.log(`[REAL AUTO-BUY RESULT] Status: ${res.ok ? 'SUCCESS' : 'FAILED'} | OrderId: ${res.orderId || '-'} | Hash: ${res.hash || '-'}`);
      console.log(`=========================================================\n`);

      if (res.ok) {
        // Sync saldo token on-chain aktual langsung sesaat setelah buy terkonfirmasi
        // agar saat sell tiba, bot langsung punya saldo pasti instan tanpa menunggu RPC lagi
        setTimeout(async () => {
          try {
            const { getOnChainTokenBalance } = await import('./solana-rent-reclaimer.mjs');
            for (let attempt = 1; attempt <= 3; attempt++) {
              await new Promise(r => setTimeout(r, 2000));
              const onChain = await getOnChainTokenBalance(signal.mint, state.readiness.wallet);
              if (onChain && onChain.uiAmount > 0) {
                const freshState = readFollowerRealState(this.dataDir);
                const targetPos = freshState.positions.find(p => p.mint === signal.mint && p.lane === lane && REAL_ACTIVE_STATUSES.has(p.status));
                if (targetPos) {
                  targetPos.acquiredTokens = onChain.uiAmount;
                  targetPos.remainingTokens = onChain.uiAmount;
                  targetPos.remainingBaseUnits = onChain.amount;
                  targetPos.updatedAt = Date.now();
                  writeFollowerRealState(this.dataDir, freshState);
                  console.log(`[REAL-BUY-SYNC] ✅ Saldo on-chain tersinkronisasi cepat: ${onChain.uiAmount} tokens (${onChain.amount} base units)`);
                }
                break;
              }
            }
          } catch (e: any) {
            console.warn(`[REAL-BUY-SYNC-WARN] ${e?.message}`);
          }
        }, 1000);
      }
    } catch (err: any) {
      console.error(`[REAL-BUY-ERR] ${err?.message}`);
    }
  }

  /**
   * Helper: Eksekusi Real Auto-Sell on-chain saat TP atau target exit tersentuh.
   */
  private async maybeExecuteRealSell(
    lane: 'LANE_1' | 'LANE_2',
    mint: string,
    tokenPriceUsd: number,
    sellRatioPct: number = 100,
    isFullExit: boolean = true,
    forceEmergencyClose: boolean = false
  ): Promise<void> {
    try {
      const config = readFollowerLiveConfig(this.dataDir);
      if (!config.autoSell) return;

      // Jika autobuyScenario aktif (S4, S6, atau BOTH), maka eksekusi nyata ditangani oleh scenario engine, bukan legacy lane
      if (config.autobuyScenario && config.autobuyScenario !== 'OFF' && !forceEmergencyClose) {
        return;
      }

      const state = readFollowerRealState(this.dataDir);
      const openPos = state.positions.find(p => p.mint === mint && p.lane === lane && REAL_ACTIVE_STATUSES.has(p.status));
      if (!openPos || openPos.remainingTokens <= 0) return;

      if (!this.page || this.page.isClosed()) return;

      // Tentukan apakah full exit atau partial sell
      let isActualFullExit = isFullExit || sellRatioPct >= 99;
      let totalRemainingUnits = BigInt(openPos.remainingBaseUnits || Math.floor(openPos.remainingTokens * 1e6).toString());
      let baseUnitsToSell: string;

      if (lane === 'LANE_2' || isActualFullExit) {
        baseUnitsToSell = totalRemainingUnits.toString();
        isActualFullExit = true;
      } else {
        // Lane 1 partial sell
        const ratioScaled = BigInt(Math.max(1, Math.min(10000, Math.round(sellRatioPct * 100))));
        const calcUnits = (totalRemainingUnits * ratioScaled) / 10000n;
        if (totalRemainingUnits - calcUnits < 100n || calcUnits <= 0n) {
          baseUnitsToSell = totalRemainingUnits.toString();
          isActualFullExit = true;
        } else {
          baseUnitsToSell = calcUnits.toString();
        }
      }

      let baseUnits = baseUnitsToSell;
      const tokensTargetToSell = Number(baseUnits) / 1e6;

      console.log(`\n---------------------------------------------------------`);
      console.log(`[REAL AUTO-SELL TRIGGER] 🚀 Mengambil route quote & kirim Real Swap SELL untuk ${openPos.symbol} (${tokensTargetToSell.toLocaleString()} tokens | ${sellRatioPct.toFixed(1)}% porsi | ${isActualFullExit ? 'FULL EXIT' : 'PARTIAL'}) di ${lane}...`);

      let sellQuote = await getBrowserSellSwapRoute(
        this.page,
        mint,
        openPos.wallet,
        baseUnits,
        6,
        config.sellSlippagePercent
      );

      // Jaring Pengaman Otomatis: Jika route gagal akibat selisih desimal (token balance is less than available balance)
      if (!sellQuote.ok && sellQuote.error && sellQuote.error.includes('token balance is less than available balance')) {
        console.warn(`[REAL AUTO-SELL] Terdeteksi selisih saldo (${sellQuote.error}). Membaca saldo on-chain riil dari blockchain...`);
        try {
          const { getOnChainTokenBalance } = await import('./solana-rent-reclaimer.mjs');
          const onChain = await getOnChainTokenBalance(mint, openPos.wallet);
          if (onChain && onChain.amount && onChain.amount !== '0') {
            openPos.remainingTokens = onChain.uiAmount;
            openPos.remainingBaseUnits = onChain.amount;
            totalRemainingUnits = BigInt(onChain.amount);
            if (lane === 'LANE_2' || isActualFullExit) {
              baseUnits = onChain.amount;
            } else {
              const ratioScaled = BigInt(Math.max(1, Math.min(10000, Math.round(sellRatioPct * 100))));
              baseUnits = ((totalRemainingUnits * ratioScaled) / 10000n).toString();
            }
            writeFollowerRealState(this.dataDir, state);
            console.log(`[REAL AUTO-SELL] Mengulang quote sell dengan saldo on-chain riil: ${onChain.uiAmount} tokens (${baseUnits} base units)...`);
            sellQuote = await getBrowserSellSwapRoute(
              this.page,
              mint,
              openPos.wallet,
              baseUnits,
              6,
              config.sellSlippagePercent
            );
          }
        } catch (e: any) {
          console.warn(`[REAL AUTO-SELL-RETRY-ERR] ${e?.message}`);
        }
      }

      if (!sellQuote.ok || !sellQuote.quote || !sellQuote.routeData) {
        console.warn(`[REAL AUTO-SELL ABORTED] Gagal route swap sell AMM (${sellQuote.error || 'NO_QUOTE'}). Menahan posisi untuk retry tick berikutnya.`);

        // Catat waktu pertama kali sell terpicu tapi gagal & simpan pending sell ratio agar loop 1.5s menembak ulang
        openPos.pendingSellRatio = sellRatioPct;
        if (!openPos.firstSellFailedAt) {
          openPos.firstSellFailedAt = Date.now();
        }
        writeFollowerRealState(this.dataDir, state);

        const errStr = (sellQuote.error || '').toLowerCase();
        const isLiquidityFailure = errStr.includes('no route') || 
                                   errStr.includes('little pool hit') || 
                                   errStr.includes('no external pool') || 
                                   errStr.includes('liquidity') ||
                                   errStr.includes('pool depleted');
        
        const failedDurationMs = Date.now() - (openPos.firstSellFailedAt || Date.now());

        // Jika rute swap gagal akibat ketiadaan likuiditas selama >= 5 menit ATAU forceEmergencyClose aktif (rotasi ke koin baru):
        // Eksekusi burn & reclaim rent SOL agar slot tidak macet dan modal sewa kembali!
        if (forceEmergencyClose || (isLiquidityFailure && failedDurationMs >= 300000)) {
          console.log(`[SAFETY-RUG-RECLAIM] ${forceEmergencyClose ? 'Rotasi koin baru / emergency force-close' : 'Likuiditas pool mati / rug-pull terkonfirmasi'} (${sellQuote.error}). Mengeksekusi burn & reclaim rent SOL...`);
          try {
            const { burnAndCloseTokenAccount } = await import('./solana-rent-reclaimer.mjs');
            const burnRes = await burnAndCloseTokenAccount(mint);
            if (burnRes.ok) {
              openPos.status = 'CLOSED';
              openPos.remainingTokens = 0;
              openPos.remainingBaseUnits = '0';
              delete openPos.pendingSellRatio;
              openPos.updatedAt = Date.now();
              openPos.audit.push({ at: Date.now(), type: 'RENT_RECLAIMED_BURN', details: burnRes });
              writeFollowerRealState(this.dataDir, state);
              console.log(`[SAFETY-RUG-RECLAIM] ✅ Berhasil burn & reclaim rent SOL: ${burnRes.tx}`);
              return;
            } else {
              console.warn(`[SAFETY-RUG-RECLAIM-FAIL] ${burnRes.message}`);
              if (burnRes.message && (burnRes.message.includes('Akun tidak ditemukan atau sudah kosong') || burnRes.message.includes('sudah kosong'))) {
                openPos.status = 'CLOSED';
                openPos.remainingTokens = 0;
                openPos.remainingBaseUnits = '0';
                delete openPos.pendingSellRatio;
                openPos.updatedAt = Date.now();
                openPos.audit.push({ at: Date.now(), type: 'RENT_ALREADY_CLOSED', details: burnRes });
                writeFollowerRealState(this.dataDir, state);
                console.log(`[SAFETY-RUG-RECLAIM] ✅ Akun on-chain sudah tertutup/bersih. Menutup status posisi lokal.`);
                return;
              } else if (forceEmergencyClose) {
                // Saat rotasi paksa, tetap tandai posisi lokal CLOSED agar slot tidak mengunci koin baru
                openPos.status = 'CLOSED';
                openPos.remainingTokens = 0;
                openPos.remainingBaseUnits = '0';
                delete openPos.pendingSellRatio;
                openPos.updatedAt = Date.now();
                openPos.audit.push({ at: Date.now(), type: 'FORCE_CLOSED_ON_ROTATION', details: burnRes });
                writeFollowerRealState(this.dataDir, state);
                console.log(`[SAFETY-RUG-RECLAIM] Posisi lokal ditutup paksa demi rotasi koin baru.`);
                return;
              }
            }
          } catch (e: any) {
            console.warn(`[SAFETY-RUG-RECLAIM-ERR] ${e?.message}`);
            if (forceEmergencyClose) {
              openPos.status = 'CLOSED';
              openPos.remainingTokens = 0;
              openPos.remainingBaseUnits = '0';
              delete openPos.pendingSellRatio;
              writeFollowerRealState(this.dataDir, state);
            }
          }
        }
        return;
      }

      // Reset tracking kegagalan jika sell rute berhasil didapat
      if (openPos.firstSellFailedAt) {
        delete openPos.firstSellFailedAt;
      }

      const res = await this.liveAdapter.submitSwapOrder(this.page, {
        side: 'SELL',
        mint,
        wallet: openPos.wallet,
        amountBaseUnits: baseUnits,
        routeData: sellQuote.routeData,
        config,
        solUsd: this.solPriceUsd,
        tokenPriceUsd,
      });

      const tokensSold = Number(baseUnits) / 10 ** (sellQuote.quote?.inDecimals ?? 6);
      const usdReceived = Number(sellQuote.routeData?.quote?.amountOutUsd || 0);

      // Hitung cost basis dari porsi yang terjual
      const soldRatioActual = openPos.remainingTokens > 0 ? Math.min(1.0, tokensSold / openPos.remainingTokens) : 1.0;
      const costBasisSold = openPos.costBasisUsd * soldRatioActual;
      const pnlUsd = usdReceived > 0 ? Number((usdReceived - costBasisSold).toFixed(4)) : 0;

      openPos.sells.push({
        side: 'SELL',
        lane,
        submittedAt: Date.now(),
        status: res.ok ? 'CONFIRMED' : 'FAILED',
        orderId: res.orderId,
        hash: res.hash,
        stakeUsd: usdReceived,
        tokenAmount: baseUnits,
        decimals: sellQuote.quote?.inDecimals ?? 6,
        solUsd: this.solPriceUsd,
        confirmedAt: res.ok ? Date.now() : undefined,
        error: res.error,
      });

      if (res.ok) {
        delete openPos.pendingSellRatio;
        if (isActualFullExit) {
          openPos.status = 'CLOSED';
          openPos.remainingTokens = 0;
          openPos.remainingBaseUnits = '0';
          openPos.realizedPnlUsd += pnlUsd;
          openPos.exitPriceUsd = tokenPriceUsd;

          // Auto-reclaim rent SOL dari token account yang sudah kosong setelah sell
          setTimeout(async () => {
            try {
              const { reclaimRentForMint } = await import('./solana-rent-reclaimer.mjs');
              console.log(`[AUTO-RECLAIM-RENT] Memeriksa akun kosong untuk reclaim rent token ${mint}...`);
              const reclaimRes = await reclaimRentForMint(mint);
              if (reclaimRes.ok && reclaimRes.reclaimedSol > 0) {
                console.log(`[AUTO-RECLAIM-RENT] ✅ Berhasil me-reclaim +${reclaimRes.reclaimedSol.toFixed(6)} SOL untuk mint ${mint}! Tx: ${reclaimRes.signatures?.[0]}`);
                auditFollowerReal(this.dataDir, state, openPos, 'RENT_RECLAIMED', {
                  reclaimedSol: reclaimRes.reclaimedSol,
                  signatures: reclaimRes.signatures,
                });
              }
            } catch (err: any) {
              console.warn(`[AUTO-RECLAIM-RENT-WARN] ${err?.message}`);
            }
          }, 4000);
        } else {
          // Parsial sell: status tetap HOLDING, kurangi saldo tersisa
          openPos.status = 'HOLDING';
          openPos.remainingTokens = Math.max(0, openPos.remainingTokens - tokensSold);
          const nextRemainingUnits = BigInt(openPos.remainingBaseUnits || '0') - BigInt(baseUnits);
          openPos.remainingBaseUnits = (nextRemainingUnits > 0n ? nextRemainingUnits : 0n).toString();
          openPos.costBasisUsd = Math.max(0, openPos.costBasisUsd - costBasisSold);
          openPos.realizedPnlUsd += pnlUsd;
          openPos.exitPriceUsd = tokenPriceUsd;
          openPos.stage1Exited = true;
          console.log(`[REAL PARTIAL SELL] ✅ Terjual ${tokensSold.toLocaleString()} token (${sellRatioPct.toFixed(1)}%). Sisa: ${openPos.remainingTokens.toLocaleString()} tokens`);
        }
      } else {
        openPos.lastError = res.error;
      }
      openPos.updatedAt = Date.now();

      auditFollowerReal(this.dataDir, state, openPos, 'REAL_SELL', { res, usdReceived, pnlUsd });
      console.log(`[REAL AUTO-SELL RESULT] Status: ${res.ok ? (isActualFullExit ? 'CLOSED' : 'PARTIAL_CONFIRMED') : 'FAILED'} | PnL: $${pnlUsd} | Hash: ${res.hash || '-'}`);
      console.log(`---------------------------------------------------------\n`);
    } catch (err: any) {
      console.error(`[REAL-SELL-ERR] ${err?.message}`);
    }
  }
}

// CLI Entrypoint
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const onceArg = args.find(a => a.startsWith('--once='));
  const onceSeconds = onceArg ? parseInt(onceArg.split('=')[1], 10) : (args.includes('--once') ? 30 : 0);
  const targetArg = args.find(a => a.startsWith('--target='));
  const targetWallet = targetArg ? targetArg.split('=')[1] : undefined;
  const dataDirArg = args.find(a => a.startsWith('--data-dir='));
  const dataDir = dataDirArg ? dataDirArg.split('=')[1] : undefined;
  const skipSmRadar = args.includes('--skip-smartmoney-radar');
  const labelArg = args.find(a => a.startsWith('--label='));
  const label = labelArg ? labelArg.split('=')[1] : undefined;

  const runner = new WalletFollowerRunner({
    dryRun,
    targetWallet,
    dataDir,
    skipSmartMoneyRadar: skipSmRadar,
    label,
  });
  attachFollowerShutdown(process, () => runner.stop(), code => process.exit(code));
  runner.start(onceSeconds).catch(async err => {
    console.error('[FATAL] Runner error:', err);
    await runner.stop().catch(() => {});
    process.exit(1);
  });
}
