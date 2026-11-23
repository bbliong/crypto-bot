import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page, type CDPSession } from 'playwright';
import WebSocket from 'ws';
import { getBrowserBuySwapRoute, getBrowserSellSwapRoute, DEFAULT_SWAP_WALLET } from '../src/browser-swap-route.js';
import { FollowerLiveAdapter } from '../src/follower-live-adapter.js';
import { scanEmptyTokenAccounts, reclaimRentForMint, burnAndCloseTokenAccount } from './solana-rent-reclaimer.mjs';
import { getSolanaRpcUrl, getSolanaRpcWsUrl } from './solana-rpc-config.mjs';

export interface FlashSettings {
  targetDevWallet: string;
  targetMmWallet: string;
  minAddSol: number;
  maxAddSol: number;
  maxEntryDelaySeconds: number;
  stakeSol: number;
  stakeUsd?: number;
  takeProfitPercent: number;
  trailingStopTriggerPercent: number;
  trailingStopDistancePercent: number;
  hardTimeoutSeconds: number;
  emergencyStopLossPercent: number;
  buySlippagePercent: number;
  sellSlippagePercent: number;
  priorityFeeSol: number;
  tipFeeSol: number;
  autoReclaimRent: boolean;
  dryRun: boolean;
  enabled: boolean;
}

export interface FlashPosition {
  mint: string;
  symbol: string;
  poolAddress?: string;
  entryTime: number;
  entryPriceUsd: number;
  entryPriceSol: number;
  stakeSol: number;
  stakeUsd?: number;
  tokenAmount: number;
  rawBaseUnits: string;
  decimals: number;
  wallet: string;
  peakPriceUsd: number;
  peakPnlPercent: number;
  lastQuoteTime: number;
  routeData?: any;
}

export interface FlashTradeRecord {
  mint: string;
  symbol: string;
  wallet: string;
  entryTime: number;
  exitTime: number;
  elapsedSeconds: number;
  entryPriceUsd: number;
  exitPriceUsd: number;
  stakeSol: number;
  stakeUsd?: number;
  pnlPercent: number;
  pnlSol: number;
  pnlUsd?: number;
  exitReason: string;
  dryRun: boolean;
  exchange?: string;
  reclaimRentDone?: boolean;
}

export interface FlashWalletState {
  wallet: string | null;
  balanceSol: number | null;
  solUsd: number;
  reclaimableRentSol: number;
  emptyAccountsCount: number;
  sessionReady: boolean;
  updatedAt: number;
}

const DEFAULT_SETTINGS: FlashSettings = {
  targetDevWallet: 'CM6dzYKMru3ewtoR737ZyesGfyFobc5tA9AJKYYrHCpG',
  targetMmWallet: 'F393sG5z8sjAWMTehMnpPizNKfkTYMoieXuYQRwrXyUk',
  minAddSol: 80.0,
  maxAddSol: 95.0,
  maxEntryDelaySeconds: 15,
  stakeSol: 0.5,
  stakeUsd: 70.0,
  takeProfitPercent: 35.0,
  trailingStopTriggerPercent: 25.0,
  trailingStopDistancePercent: 8.0,
  hardTimeoutSeconds: 45,
  emergencyStopLossPercent: -15.0,
  buySlippagePercent: 15,
  sellSlippagePercent: 20,
  priorityFeeSol: 0.0001,
  tipFeeSol: 0.0001,
  autoReclaimRent: true,
  dryRun: true,
  enabled: true,
};

export class FlashSyndicateRunner {
  private cdpEndpoint: string;
  private dataDir: string;
  private settings: FlashSettings;
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private cdp: CDPSession | null = null;
  private isRunning = false;
  private seenAddTxs = new Set<string>();
  private activePosition: FlashPosition | null = null;
  private positionMonitorTimer: NodeJS.Timeout | null = null;
  private pollIntervalTimer: NodeJS.Timeout | null = null;
  private walletCheckTimer: NodeJS.Timeout | null = null;
  private onceTimeoutTimer: NodeJS.Timeout | null = null;
  private settingsWatcherTimer: NodeJS.Timeout | null = null;
  private rpcWs: WebSocket | null = null;
  private rpcWsPingTimer: NodeJS.Timeout | null = null;
  private subscribedMints = new Set<string>();

  private liveAdapter: FollowerLiveAdapter = new FollowerLiveAdapter();
  private currentWallet: string | null = null;
  private currentBalanceSol: number | null = null;
  private solPriceUsd: number = 140.0;
  private reclaimableRentSol: number = 0;
  private emptyAccountsCount: number = 0;

  constructor(options: {
    cdpEndpoint?: string;
    dataDir?: string;
    dryRun?: boolean;
    stakeSol?: number;
    timeoutSeconds?: number;
    tpPercent?: number;
    onceSeconds?: number;
  } = {}) {
    this.cdpEndpoint = options.cdpEndpoint || process.env.CDP_ENDPOINT || 'http://127.0.0.1:9223';
    this.dataDir = options.dataDir || join(process.cwd(), 'data', 'follower-flash');
    if (!existsSync(this.dataDir)) {
      mkdirSync(this.dataDir, { recursive: true });
    }

    this.settings = this.loadSettings();
    if (options.dryRun !== undefined) this.settings.dryRun = options.dryRun;
    if (options.stakeSol !== undefined) this.settings.stakeSol = options.stakeSol;
    if (options.timeoutSeconds !== undefined) this.settings.hardTimeoutSeconds = options.timeoutSeconds;
    if (options.tpPercent !== undefined) this.settings.takeProfitPercent = options.tpPercent;

    if (options.onceSeconds && options.onceSeconds > 0) {
      this.onceTimeoutTimer = setTimeout(() => {
        console.log(`[FLASH RUNNER] Timer --once=${options.onceSeconds}s selesai. Menghentikan worker...`);
        this.stop();
      }, options.onceSeconds * 1000);
    }
  }

  private loadSettings(): FlashSettings {
    const p = join(this.dataDir, 'flash-settings.json');
    if (existsSync(p)) {
      try {
        return { ...DEFAULT_SETTINGS, ...JSON.parse(readFileSync(p, 'utf8')) };
      } catch {}
    }
    return { ...DEFAULT_SETTINGS };
  }

  private persistSettings(): void {
    try {
      writeFileSync(join(this.dataDir, 'flash-settings.json'), JSON.stringify(this.settings, null, 2), 'utf8');
    } catch {}
  }

  private logActivity(msg: string): void {
    const timeStr = new Date().toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta' });
    const logLine = `[${timeStr}] ${msg}`;
    console.log(logLine);
    try {
      appendFileSync(join(this.dataDir, 'activity.log'), logLine + '\n', 'utf8');
    } catch {}
  }

  public async start(): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;
    const stakeUsdEst = (this.settings.stakeSol * this.solPriceUsd).toFixed(2);
    this.logActivity(`⚡ Memulai Flash Syndicate Front-Run Scalper (Full WebSocket & AMM Swap add-fol)...`);
    this.logActivity(`Target Dev: ${this.settings.targetDevWallet}`);
    this.logActivity(`Mode: ${this.settings.dryRun ? '🧪 PAPER QUOTE (Real AMM)' : '⚡ REAL AUTO-BUY'} | Stake: ${this.settings.stakeSol} SOL ($${stakeUsdEst}) | TP: +${this.settings.takeProfitPercent}% | Timeout: ${this.settings.hardTimeoutSeconds}s`);

    await this.connectTab();
    this.startDetectionLoop();
    this.startWalletReadinessLoop();
    this.startSettingsWatcher();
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

  private async ensureTokenSubscribed(mint: string): Promise<void> {
    if (!mint || this.subscribedMints.has(mint) || !this.page || this.page.isClosed()) return;
    try {
      const sent = await this.page.evaluate((m) => {
        const ws = (window as any).__gmgnWs;
        if (!ws || ws.readyState !== 1) return false;
        ws.send(JSON.stringify({
          action: 'subscribe',
          channel: 'token_activity',
          f: 'w',
          id: `sub_act_${m.slice(0, 8)}`,
          data: [{ chain: 'sol', addresses: m }]
        }));
        ws.send(JSON.stringify({
          action: 'subscribe',
          channel: 'token_activity_info_all',
          f: 'w',
          id: `sub_act_all_${m.slice(0, 8)}`,
          data: [{ chain: 'sol', addresses: m }]
        }));
        ws.send(JSON.stringify({
          action: 'subscribe',
          channel: 'token_stat',
          f: 'w',
          id: `sub_stat_${m.slice(0, 8)}`,
          data: [{ chain: 'sol', addresses: m }]
        }));
        return true;
      }, mint);

      if (sent) {
        this.subscribedMints.add(mint);
        this.logActivity(`📡 [GMGN WS] Subscribed sub-second channels (token_activity & token_stat) untuk ${mint.slice(0, 8)}...`);
      }
    } catch {}
  }

  private attachCdpSocketFrames(cdp: CDPSession): void {
    cdp.on('Network.webSocketFrameReceived', ({ response }) => {
      const payload = response.payloadData;
      if (!payload || !payload.startsWith('{')) return;
      try {
        const msg = JSON.parse(payload);

        // 1. Tangkap aktivitas wallet target dev secara sub-detik
        const isWalletChannel = msg.channel === 'following_wallet_activity' ||
          msg.channel === 'wallet_trade_data' ||
          msg.channel === 'wallet_activity_info';
        if (isWalletChannel && Array.isArray(msg.data)) {
          for (const item of msg.data) {
            const maker = item.m || item.maker || item.wallet;
            if (maker === this.settings.targetDevWallet) {
              const action = String(item.s || item.e || item.action || '').toLowerCase();
              if (action === 'add' || action === 'buy') {
                this.logActivity(`⚡ [GMGN WS WALLET] Dev trade event '${action.toUpperCase()}' terdeteksi di WebSocket!`);
                void this.checkDevActivities();
              }
            }
          }
        }

        // 2. ZERO-LAG DUMP PROTECTOR: Tangkap dump dev / bundler saat posisi terbuka
        if (this.activePosition && (msg.channel === 'token_activity' || msg.channel === 'token_activity_info_all') && Array.isArray(msg.data)) {
          for (const act of msg.data) {
            if (act.a === this.activePosition.mint && act.e === 'sell') {
              const makerTags: string[] = [];
              if (Array.isArray(act.tts)) act.tts.forEach((t: any) => makerTags.push(String(t).toLowerCase()));
              if (Array.isArray(act.t)) act.t.forEach((t: any) => makerTags.push(String(t).toLowerCase()));
              const isDevOrBundler = makerTags.some((t) => t === 'dev' || t === 'bundler' || t === 'creator');
              if (isDevOrBundler) {
                const usd = Number(act.u || 0);
                this.logActivity(`🚨 [ZERO-LAG DUMP PROTECTOR] Terdeteksi SELL dari ${makerTags.join('/')} ($${usd.toFixed(0)}) pada ${this.activePosition.symbol}! Eksekusi Emergency Exit INSTAN!`);
                void this.closePosition('ZERO_LAG_DEV_DUMP', Number(act.p || this.activePosition.entryPriceUsd));
                break;
              }
            }
          }
        }

        // 3. Sub-second price ticks
        if (this.activePosition && msg.channel === 'token_stat' && Array.isArray(msg.data)) {
          for (const stat of msg.data) {
            if (stat.a === this.activePosition.mint && stat.p) {
              const p = Number(stat.p);
              if (p > (this.activePosition.peakPriceUsd || 0)) {
                this.activePosition.peakPriceUsd = p;
              }
            }
          }
        }
      } catch {}
    });
  }

  private connectSolanaRpcWs(): void {
    if (this.rpcWs) {
      try { this.rpcWs.terminate(); } catch {}
      this.rpcWs = null;
    }
    const wsUrl = getSolanaRpcWsUrl();
    const devWallet = this.settings.targetDevWallet;
    if (!devWallet) return;

    try {
      this.rpcWs = new WebSocket(wsUrl);

      this.rpcWs.on('open', () => {
        this.logActivity(`🟢 [SOLANA RPC WS] Terhubung ke ${wsUrl}. logsSubscribe aktif ke Dev: ${devWallet.slice(0, 8)}...`);
        const subReq = {
          jsonrpc: '2.0',
          id: Date.now(),
          method: 'logsSubscribe',
          params: [
            { mentions: [devWallet] },
            { commitment: 'processed' }
          ]
        };
        this.rpcWs?.send(JSON.stringify(subReq));

        if (this.rpcWsPingTimer) clearInterval(this.rpcWsPingTimer);
        this.rpcWsPingTimer = setInterval(() => {
          if (this.rpcWs?.readyState === WebSocket.OPEN) {
            this.rpcWs.ping();
          }
        }, 30000);
      });

      this.rpcWs.on('message', async (data: WebSocket.Data) => {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.method === 'logsNotification') {
            const logs = msg.params?.result?.value?.logs || [];
            const sig = msg.params?.result?.value?.signature;
            const logStr = logs.join(' ');
            if (
              logStr.includes('Initialize') ||
              logStr.includes('AddLiquidity') ||
              logStr.includes('cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG') || // Meteora CPMM
              logStr.includes('Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB') || // Meteora DAMM
              logStr.includes('675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8')    // Raydium v4
            ) {
              this.logActivity(`⚡ [SOLANA RPC 0ms EVENT] Terdeteksi genesis pool AMM dari Dev! Sig: ${sig?.slice(0, 8)}...`);
              void this.checkDevActivities();
            }
          }
        } catch {}
      });

      this.rpcWs.on('error', () => {});
      this.rpcWs.on('close', () => {
        if (this.rpcWsPingTimer) clearInterval(this.rpcWsPingTimer);
        if (this.isRunning) {
          setTimeout(() => this.connectSolanaRpcWs(), 5000);
        }
      });
    } catch {}
  }

  private async checkTokenSecurity(mint: string): Promise<{ safe: boolean; reason?: string }> {
    if (!this.page || this.page.isClosed()) return { safe: true };
    try {
      const res = await this.page.evaluate(async (m) => {
        try {
          const [rDev, rBundler] = await Promise.all([
            fetch('/api/v1/token_dev_info/sol/' + m, { credentials: 'include' }).then(r => r.json()).catch(() => null),
            fetch('/api/v1/token_bundler_stat/sol/' + m, { credentials: 'include' }).then(r => r.json()).catch(() => null)
          ]);
          return { dev: rDev?.data || null, bundler: rBundler?.data || null };
        } catch {
          return null;
        }
      }, mint);

      if (res) {
        const creatorStatus = res.dev?.creator_token_status;
        const bundlerMaxRatio = Number(res.bundler?.bundler_max_hold_ratio || 0);
        const bundlerSwapSol = Number(res.bundler?.bundler_swap_quote_amount || 0);

        if (creatorStatus === 'creator_close') {
          return { safe: false, reason: 'DEV_ALREADY_SOLD_OUT (creator_close)' };
        }
        if (bundlerMaxRatio > 50) {
          return { safe: false, reason: `BUNDLER_HOARDING_EXCESSIVE (${bundlerMaxRatio.toFixed(1)}% > 50%)` };
        }
        if (bundlerSwapSol > 250) {
          return { safe: false, reason: `BUNDLER_ALREADY_DUMPED (${bundlerSwapSol.toFixed(0)} SOL)` };
        }
      }
      return { safe: true };
    } catch {
      return { safe: true };
    }
  }

  private startSettingsWatcher(): void {
    if (this.settingsWatcherTimer) clearInterval(this.settingsWatcherTimer);
    this.settingsWatcherTimer = setInterval(() => {
      try {
        const p = join(this.dataDir, 'flash-settings.json');
        if (existsSync(p)) {
          const raw = JSON.parse(readFileSync(p, 'utf8'));
          let changed = false;
          if (raw.dryRun !== undefined && raw.dryRun !== this.settings.dryRun) {
            this.settings.dryRun = raw.dryRun;
            changed = true;
          }
          if (raw.enabled !== undefined && raw.enabled !== this.settings.enabled) {
            this.settings.enabled = raw.enabled;
            changed = true;
          }
          if (raw.stakeSol !== undefined && raw.stakeSol !== this.settings.stakeSol) {
            this.settings.stakeSol = raw.stakeSol;
            changed = true;
          }
          if (raw.takeProfitPercent !== undefined && raw.takeProfitPercent !== this.settings.takeProfitPercent) {
            this.settings.takeProfitPercent = raw.takeProfitPercent;
            changed = true;
          }
          if (raw.hardTimeoutSeconds !== undefined && raw.hardTimeoutSeconds !== this.settings.hardTimeoutSeconds) {
            this.settings.hardTimeoutSeconds = raw.hardTimeoutSeconds;
            changed = true;
          }
          if (raw.targetDevWallet && raw.targetDevWallet !== this.settings.targetDevWallet) {
            this.settings.targetDevWallet = raw.targetDevWallet;
            changed = true;
            this.connectSolanaRpcWs();
          }
          if (changed) {
            this.logActivity(`🔄 [HOT CONFIG RELOAD] Mode: ${this.settings.dryRun ? 'DRY_RUN' : 'REAL'} | Enabled: ${this.settings.enabled} | Stake: ${this.settings.stakeSol} SOL | TP: +${this.settings.takeProfitPercent}% | Timeout: ${this.settings.hardTimeoutSeconds}s`);
          }
        }
      } catch {}
    }, 3000);
  }

  private async connectTab(): Promise<void> {
    try {
      this.browser = await chromium.connectOverCDP(this.cdpEndpoint);
      const contexts = this.browser.contexts();
      this.context = contexts[0] || (await this.browser.newContext());

      const targetUrlPart = `/sol/address/${this.settings.targetDevWallet}`;
      const pages = this.context.pages();
      let tab = pages.find((p) => p.url().includes(targetUrlPart));

      if (!tab) {
        this.logActivity(`Tab 2 untuk Dev ${this.settings.targetDevWallet.slice(0, 8)}... belum ada. Membuka tab baru di Chrome 9223...`);
        tab = await this.context.newPage();
        const devUrl = `https://gmgn.ai/sol/address/${this.settings.targetDevWallet}?chain=sol`;
        await tab.goto(devUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
      } else {
        this.logActivity(`Menghubungkan ke Tab 2 eksisting: ${tab.url()}`);
      }

      this.page = tab;
      this.liveAdapter.attachPageListeners(this.page);

      // Injeksi GMGN WebSocket hook
      await this.installGmgnWebSocketHook(this.page);

      // Hubungkan CDP Session
      this.cdp = await this.context.newCDPSession(this.page);
      this.attachCdpSocketFrames(this.cdp);
      await this.cdp.send('Network.enable');

      // Trigger user_info fetch agar Bearer Token GMGN langsung tertangkap
      this.page.evaluate(() => {
        try { fetch('/api/v1/user_info', { credentials: 'include' }); } catch {}
      }).catch(() => {});

      // Sambungkan Solana RPC WebSocket listener
      this.connectSolanaRpcWs();

      this.logActivity(`✅ Tab 2 terhubung ke Chrome CDP, WebSocket hook aktif, dan Solana RPC WS listening.`);
      await this.updateWalletReadiness();
    } catch (err: any) {
      this.logActivity(`❌ Gagal menghubungkan ke Chrome CDP: ${err.message}. Mencoba lagi dalam 5 detik...`);
      if (this.isRunning) {
        setTimeout(() => this.connectTab(), 5000);
      }
    }
  }

  private startWalletReadinessLoop(): void {
    if (this.walletCheckTimer) clearInterval(this.walletCheckTimer);
    this.walletCheckTimer = setInterval(async () => {
      if (!this.isRunning || !this.page || this.page.isClosed()) return;
      await this.updateWalletReadiness();
    }, 15000);
  }

  private async updateWalletReadiness(): Promise<void> {
    if (!this.page || this.page.isClosed()) return;
    try {
      const sess = await this.liveAdapter.detectWalletAndAuth(this.page);
      if (sess.wallet) {
        this.currentWallet = sess.wallet;
        const bal = await this.liveAdapter.getWalletBalance(sess.wallet);
        this.currentBalanceSol = bal.balanceSol;
        if (bal.solUsd && bal.solUsd > 0) {
          this.solPriceUsd = bal.solUsd;
        }

        try {
          const scan = await scanEmptyTokenAccounts(undefined, sess.wallet);
          this.reclaimableRentSol = scan.totalReclaimableSol || 0;
          this.emptyAccountsCount = scan.emptyCount || 0;
        } catch {}

        const walletState: FlashWalletState = {
          wallet: this.currentWallet,
          balanceSol: this.currentBalanceSol,
          solUsd: this.solPriceUsd,
          reclaimableRentSol: this.reclaimableRentSol,
          emptyAccountsCount: this.emptyAccountsCount,
          sessionReady: Boolean(sess.auth),
          updatedAt: Date.now(),
        };

        writeFileSync(join(this.dataDir, 'flash-wallet.json'), JSON.stringify(walletState, null, 2), 'utf8');
      }
    } catch {}
  }

  private startDetectionLoop(): void {
    if (this.pollIntervalTimer) clearInterval(this.pollIntervalTimer);
    this.primeExistingAddTxs();

    this.pollIntervalTimer = setInterval(async () => {
      if (!this.isRunning || !this.page || this.page.isClosed()) return;
      await this.checkDevActivities();
    }, 1200);
  }

  private async primeExistingAddTxs(): Promise<void> {
    if (!this.page || this.page.isClosed()) return;
    try {
      const dev = this.settings.targetDevWallet;
      const res = await this.page.evaluate(async (d) => {
        try {
          const r = await fetch(`https://gmgn.ai/vas/api/v1/wallet_activity/sol?wallet=${d}&type=add&limit=5`);
          return await r.json();
        } catch {
          return null;
        }
      }, dev);

      const list = res?.data?.activities || [];
      for (const a of list) {
        if (a.tx_hash) this.seenAddTxs.add(a.tx_hash);
      }
      this.logActivity(`Primer: Mengabaikan ${this.seenAddTxs.size} transaksi Add masa lalu. Menunggu peluncuran token BARU...`);
    } catch {}
  }

  private async checkDevActivities(): Promise<void> {
    if (!this.page || this.page.isClosed()) return;
    try {
      const dev = this.settings.targetDevWallet;
      const res = await this.page.evaluate(async (d) => {
        try {
          const r = await fetch(`https://gmgn.ai/vas/api/v1/wallet_activity/sol?wallet=${d}&type=add&type=remove&limit=4`);
          return await r.json();
        } catch {
          return null;
        }
      }, dev);

      const list = res?.data?.activities || [];
      for (const a of list) {
        if (!a.tx_hash) continue;

        if (a.event_type === 'add' && !this.seenAddTxs.has(a.tx_hash)) {
          this.seenAddTxs.add(a.tx_hash);
          await this.handleNewPoolDetected(a);
        } else if (a.event_type === 'remove' && this.activePosition && a.token?.address === this.activePosition.mint) {
          this.logActivity(`⚠️ [EARLY DEV REMOVE DETECTED] Dev menarik likuiditas sebelum batas waktu! Segera exit darurat...`);
          await this.closePosition('DEV_EARLY_REMOVE');
        }
      }
    } catch {}
  }

  private async handleNewPoolDetected(activity: any): Promise<void> {
    if (!this.settings.enabled) {
      this.logActivity(`⏩ Diabaikan: Runner dinonaktifkan (enabled: false).`);
      return;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const txTime = activity.timestamp || nowSec;
    const delaySec = Math.max(0, nowSec - txTime);

    const mint = activity.token?.address;
    const symbol = activity.token?.symbol || 'UNKNOWN';
    const quoteSol = Number(activity.quote_amount || 0);

    this.logActivity(`🚨 [NEW POOL DETECTED] Token: ${symbol} (${mint?.slice(0, 8)}...) | Injeksi: ${quoteSol} SOL | Delay: ${delaySec}s`);

    // Guard 1: Injeksi SOL harus sesuai karakteristik sindikat (~85 SOL)
    if (quoteSol < this.settings.minAddSol || quoteSol > this.settings.maxAddSol) {
      this.logActivity(`⏩ Diabaikan: Injeksi ${quoteSol} SOL di luar rentang sindikat (${this.settings.minAddSol}–${this.settings.maxAddSol} SOL)`);
      return;
    }

    // Guard 2: Waktu keterlambatan maksimal
    if (delaySec > this.settings.maxEntryDelaySeconds) {
      this.logActivity(`⏩ Diabaikan: Terlambat ${delaySec}s (> ${this.settings.maxEntryDelaySeconds}s). Mencegah terbeli di pucuk bundler.`);
      return;
    }

    // Guard 3: Token Security Pre-Check (Anti Dev Sold Out & Anti Bundler Hoarding)
    const sec = await this.checkTokenSecurity(mint);
    if (!sec.safe) {
      this.logActivity(`⛔ [PRE-ENTRY SECURITY REJECT] ${symbol}: ${sec.reason}`);
      return;
    }

    // Jika sedang ada posisi aktif, selesaikan dulu
    if (this.activePosition) {
      this.logActivity(`⚠️ Masih ada posisi aktif pada ${this.activePosition.symbol}. Menutup posisi sebelumnya terlebih dahulu...`);
      await this.closePosition('NEW_POOL_OVERRIDE');
    }

    // Eksekusi Beli Instan menggunakan AMM Swap Route asli
    await this.executeEntry(mint, symbol, quoteSol, delaySec);
  }

  private async executeEntry(mint: string, symbol: string, quoteSol: number, delaySec: number): Promise<void> {
    const wallet = this.currentWallet || DEFAULT_SWAP_WALLET;
    const stakeUsd = this.settings.stakeSol * this.solPriceUsd;

    this.logActivity(`⚡ [FAST ENTRY TRIGGERED] Meminta rute swap BUY ke AMM (Meteora DYN2 / Raydium)...`);
    this.logActivity(`   Token: ${symbol} | Mint: ${mint} | Modal: ${this.settings.stakeSol} SOL ($${stakeUsd.toFixed(2)}) | Slippage: ${this.settings.buySlippagePercent}%`);

    if (!this.page || this.page.isClosed()) {
      this.logActivity(`❌ Browser context tidak tersedia untuk eksekusi swap.`);
      return;
    }

    const buyRoute = await getBrowserBuySwapRoute(
      this.page,
      mint,
      wallet,
      stakeUsd,
      this.solPriceUsd,
      this.settings.buySlippagePercent,
      3
    );

    if (!buyRoute.ok || !buyRoute.quote) {
      this.logActivity(`❌ [BUY QUOTE FAILED] Gagal mendapatkan kuotasi beli AMM: ${buyRoute.error || 'Unknown error'}`);
      return;
    }

    const decimals = buyRoute.quote.outDecimals ?? 6;
    const rawBaseUnits = buyRoute.quote.outAmount || '0';
    const tokenAmount = Number(rawBaseUnits) / 10 ** decimals;
    const entryPriceUsd = buyRoute.impliedPriceUsd || (stakeUsd / (tokenAmount > 0 ? tokenAmount : 1));
    const entryPriceSol = this.settings.stakeSol / (tokenAmount > 0 ? tokenAmount : 1);

    this.logActivity(`✅ [BUY QUOTE SUCCESS] Diterima ${tokenAmount.toLocaleString()} tokens | Implied Price: $${entryPriceUsd.toFixed(8)} | Exchange: ${buyRoute.quote.exchange || 'AMM'} | Latency: ${buyRoute.latencyMs}ms`);

    // Eksekusi Real Order jika mode REAL AUTO-BUY
    if (!this.settings.dryRun) {
      this.logActivity(`⚡ [REAL BUY ORDER] Mengirim real swap order ke GMGN API...`);
      try {
        const submitResult = await this.liveAdapter.submitSwapOrder(this.page, {
          side: 'BUY',
          mint,
          wallet,
          amountBaseUnits: Math.floor((this.settings.stakeSol) * 1_000_000_000).toString(),
          routeData: buyRoute.routeData,
          config: {
            buySlippagePercent: this.settings.buySlippagePercent,
            sellSlippagePercent: this.settings.sellSlippagePercent,
            priorityFeeSol: this.settings.priorityFeeSol,
            tipFeeSol: this.settings.tipFeeSol,
          } as any,
          solUsd: this.solPriceUsd,
          tokenPriceUsd: entryPriceUsd,
        });

        if (submitResult.ok) {
          this.logActivity(`🎉 [REAL BUY SUCCESS] Order Terkirim! OrderId: ${submitResult.orderId} | TxHash: ${submitResult.hash}`);
        } else {
          this.logActivity(`❌ [REAL BUY FAILED] Order ditolak: ${submitResult.error}`);
        }
      } catch (err: any) {
        this.logActivity(`❌ [REAL BUY EXCEPTION] ${err?.message}`);
      }
    }

    this.activePosition = {
      mint,
      symbol,
      poolAddress: buyRoute.resolvedPairAddress || undefined,
      entryTime: Date.now(),
      entryPriceSol,
      entryPriceUsd,
      stakeSol: this.settings.stakeSol,
      stakeUsd,
      tokenAmount,
      rawBaseUnits,
      decimals,
      wallet,
      peakPriceUsd: entryPriceUsd,
      peakPnlPercent: 0,
      lastQuoteTime: Date.now(),
      routeData: buyRoute.routeData,
    };

    this.logActivity(`🎯 [FAST ENTRY CONFIRMED] ${symbol} | Mint: ${mint} | Stake: ${this.settings.stakeSol} SOL ($${stakeUsd.toFixed(2)}) | Price: $${entryPriceUsd.toFixed(8)} | T+${delaySec}s`);
    this.persistActivePosition();

    // Langsung subscribe token ke WebSocket GMGN sub-detik
    void this.ensureTokenSubscribed(mint);

    this.startPositionMonitoring();
  }

  private startPositionMonitoring(): void {
    if (this.positionMonitorTimer) clearInterval(this.positionMonitorTimer);

    this.positionMonitorTimer = setInterval(async () => {
      if (!this.activePosition) {
        if (this.positionMonitorTimer) clearInterval(this.positionMonitorTimer);
        return;
      }
      await this.evaluateActivePositionTick();
    }, 1000);
  }

  private async evaluateActivePositionTick(): Promise<void> {
    if (!this.activePosition || !this.page || this.page.isClosed()) return;

    const pos = this.activePosition;
    const elapsedSec = Math.floor((Date.now() - pos.entryTime) / 1000);
    const wallet = pos.wallet || this.currentWallet || DEFAULT_SWAP_WALLET;

    // Kuotasi Jual Nyata ke AMM (Meteora DYN2 / Raydium) persis seperti add-fol
    const sellQuote = await getBrowserSellSwapRoute(
      this.page,
      pos.mint,
      wallet,
      pos.rawBaseUnits,
      pos.decimals,
      this.settings.sellSlippagePercent,
      1,
      pos.poolAddress
    );

    let currentPriceUsd = pos.entryPriceUsd;
    let pnlSol = 0;
    let pnlPercent = 0;

    if (sellQuote.ok && sellQuote.quote) {
      const solOut = Number(sellQuote.quote.outAmount || 0) / 1e9;
      pnlSol = solOut - pos.stakeSol;
      pnlPercent = (pnlSol / pos.stakeSol) * 100;
      if (sellQuote.impliedPriceUsd && sellQuote.impliedPriceUsd > 0) {
        currentPriceUsd = sellQuote.impliedPriceUsd;
      } else {
        currentPriceUsd = pos.entryPriceUsd * (1 + pnlPercent / 100);
      }
    } else {
      const errStr = (sellQuote.error || '').toLowerCase();
      // Deteksi instan jika likuiditas AMM sudah ditarik dev (pool rug)
      if (errStr.includes('no route') || errStr.includes('no external pool') || errStr.includes('little pool hit') || errStr.includes('zero liquidity')) {
        this.logActivity(`🚨 [EARLY RUG DETECTED] Router AMM melaporkan pool kosong / likuiditas ditarik (${sellQuote.error}) pada T+${elapsedSec}s!`);
        await this.closePosition('DEV_EARLY_REMOVE', currentPriceUsd, -100, -pos.stakeSol);
        return;
      }
    }

    if (pnlPercent > pos.peakPnlPercent) {
      pos.peakPnlPercent = pnlPercent;
      pos.peakPriceUsd = currentPriceUsd;
    }

    const sign = pnlPercent >= 0 ? '+' : '';
    const pnlUsd = (pnlSol * this.solPriceUsd);
    this.logActivity(`[FLASH TICK] +${elapsedSec}s | ${pos.symbol} | Price: $${currentPriceUsd.toFixed(8)} | PnL: ${sign}${pnlPercent.toFixed(1)}% (${sign}${pnlSol.toFixed(4)} SOL / ${sign}$${pnlUsd.toFixed(2)}) | Peak: +${pos.peakPnlPercent.toFixed(1)}%`);

    // Evaluasi Aturan Exit:
    // 1. Take Profit Tercapai
    if (pnlPercent >= this.settings.takeProfitPercent) {
      this.logActivity(`🚀 [TAKE PROFIT TRIGGERED] Target +${this.settings.takeProfitPercent}% tercapai (${sign}${pnlPercent.toFixed(1)}%) pada detik ke-${elapsedSec}!`);
      await this.closePosition('TAKE_PROFIT', currentPriceUsd, pnlPercent, pnlSol);
      return;
    }

    // 2. Trailing Stop
    if (pos.peakPnlPercent >= this.settings.trailingStopTriggerPercent) {
      const drawdown = pos.peakPnlPercent - pnlPercent;
      if (drawdown >= this.settings.trailingStopDistancePercent) {
        this.logActivity(`📉 [TRAILING STOP TRIGGERED] Mundur ${drawdown.toFixed(1)}% dari puncak (+${pos.peakPnlPercent.toFixed(1)}% -> ${sign}${pnlPercent.toFixed(1)}%) pada detik ke-${elapsedSec}!`);
        await this.closePosition('TRAILING_STOP', currentPriceUsd, pnlPercent, pnlSol);
        return;
      }
    }

    // 3. Hard Timeout Exit (45 Detik)
    if (elapsedSec >= this.settings.hardTimeoutSeconds) {
      this.logActivity(`⏰ [HARD TIMEOUT EXIT] Batas waktu ${this.settings.hardTimeoutSeconds}s habis! Wajib sell 100% untuk mendahului dev rug.`);
      await this.closePosition('HARD_TIMEOUT_45S', currentPriceUsd, pnlPercent, pnlSol);
      return;
    }

    // 4. Emergency Stop Loss
    if (pnlPercent <= this.settings.emergencyStopLossPercent) {
      this.logActivity(`🛑 [STOP LOSS TRIGGERED] PnL drop ke ${pnlPercent.toFixed(1)}% (<= ${this.settings.emergencyStopLossPercent}%). Menghentikan kerugian.`);
      await this.closePosition('STOP_LOSS', currentPriceUsd, pnlPercent, pnlSol);
      return;
    }
  }

  private async closePosition(reason: string, exitPriceUsd?: number, pnlPercent?: number, pnlSol?: number): Promise<void> {
    if (!this.activePosition) return;

    if (this.positionMonitorTimer) {
      clearInterval(this.positionMonitorTimer);
      this.positionMonitorTimer = null;
    }

    const pos = this.activePosition;
    const exitTime = Date.now();
    const elapsedSec = Math.floor((exitTime - pos.entryTime) / 1000);
    const wallet = pos.wallet || this.currentWallet || DEFAULT_SWAP_WALLET;

    let finalPnlSol = pnlSol ?? 0;
    let finalPnlPercent = pnlPercent ?? 0;
    let finalPriceUsd = exitPriceUsd ?? pos.entryPriceUsd;

    // Ambil kuotasi jual final jika belum ada
    if (pnlSol === undefined && this.page && !this.page.isClosed()) {
      try {
        const sellRoute = await getBrowserSellSwapRoute(
          this.page,
          pos.mint,
          wallet,
          pos.rawBaseUnits,
          pos.decimals,
          this.settings.sellSlippagePercent,
          2,
          pos.poolAddress
        );
        if (sellRoute.ok && sellRoute.quote) {
          const solOut = Number(sellRoute.quote.outAmount || 0) / 1e9;
          finalPnlSol = solOut - pos.stakeSol;
          finalPnlPercent = (finalPnlSol / pos.stakeSol) * 100;
          finalPriceUsd = sellRoute.impliedPriceUsd || finalPriceUsd;
        }
      } catch {}
    }

    // Jika Real Order: submitSwapOrder SELL ke GMGN
    if (!this.settings.dryRun && this.page && !this.page.isClosed()) {
      this.logActivity(`⚡ [REAL SELL ORDER] Mengirim real sell order ke GMGN API untuk ${pos.symbol}...`);
      try {
        const sellRoute = await getBrowserSellSwapRoute(
          this.page,
          pos.mint,
          wallet,
          pos.rawBaseUnits,
          pos.decimals,
          this.settings.sellSlippagePercent,
          3,
          pos.poolAddress
        );
        if (sellRoute.ok && sellRoute.routeData) {
          const submitSell = await this.liveAdapter.submitSwapOrder(this.page, {
            side: 'SELL',
            mint: pos.mint,
            wallet,
            amountBaseUnits: pos.rawBaseUnits,
            routeData: sellRoute.routeData,
            config: {
              buySlippagePercent: this.settings.buySlippagePercent,
              sellSlippagePercent: this.settings.sellSlippagePercent,
              priorityFeeSol: this.settings.priorityFeeSol,
              tipFeeSol: this.settings.tipFeeSol,
            } as any,
            solUsd: this.solPriceUsd,
            tokenPriceUsd: finalPriceUsd,
          });
          this.logActivity(`[REAL SELL RES] Status: ${submitSell.ok ? 'SUKSES' : 'GAGAL'} | Hash/Order: ${submitSell.hash || submitSell.orderId || submitSell.error}`);
        }
      } catch (err: any) {
        this.logActivity(`❌ [REAL SELL ERROR] ${err?.message}`);
      }
    }

    const pnlUsd = finalPnlSol * this.solPriceUsd;
    const record: FlashTradeRecord = {
      mint: pos.mint,
      symbol: pos.symbol,
      wallet,
      entryTime: pos.entryTime,
      exitTime,
      elapsedSeconds: elapsedSec,
      entryPriceUsd: pos.entryPriceUsd,
      exitPriceUsd: finalPriceUsd,
      stakeSol: pos.stakeSol,
      stakeUsd: pos.stakeSol * this.solPriceUsd,
      pnlPercent: Number(finalPnlPercent.toFixed(2)),
      pnlSol: Number(finalPnlSol.toFixed(4)),
      pnlUsd: Number(pnlUsd.toFixed(2)),
      exitReason: reason,
      dryRun: this.settings.dryRun,
      reclaimRentDone: false,
    };

    const sign = finalPnlPercent >= 0 ? '+' : '';
    this.logActivity(`🏁 [POSITION CLOSED] ${pos.symbol} | Reason: ${reason} | Durasi: ${elapsedSec}s | PnL: ${sign}${finalPnlPercent.toFixed(1)}% (${sign}${finalPnlSol.toFixed(4)} SOL / ${sign}$${pnlUsd.toFixed(2)})`);

    try {
      appendFileSync(join(this.dataDir, 'trades.jsonl'), JSON.stringify(record) + '\n', 'utf8');
    } catch {}

    this.activePosition = null;
    this.persistActivePosition();

    // Reclaim Rent Akun Token (Persis seperti add-fol)
    if (this.settings.autoReclaimRent) {
      this.reclaimTokenRentAsync(pos.mint, wallet, pos.symbol);
    }
  }

  private async reclaimTokenRentAsync(mint: string, wallet: string, symbol: string): Promise<void> {
    try {
      this.logActivity(`♻️ [RENT RECLAIM] Memulai reclaim rent untuk akun token ${symbol} (${mint.slice(0, 8)}...)...`);
      setTimeout(async () => {
        try {
          const reclaim = await reclaimRentForMint(mint, wallet);
          if (reclaim.ok && reclaim.reclaimedSol > 0) {
            this.logActivity(`♻️ [RENT RECLAIM SUCCESS] Berhasil me-reclaim +${reclaim.reclaimedSol.toFixed(4)} SOL dari akun kosong ${symbol}!`);
          } else {
            this.logActivity(`♻️ [RENT RECLAIM] Akun masih memiliki sisa debu token. Menjalankan burnAndCloseTokenAccount...`);
            const burnRes = await burnAndCloseTokenAccount(mint, wallet);
            if (burnRes.ok && burnRes.reclaimedSol > 0) {
              this.logActivity(`♻️ [BURN & RECLAIM SUCCESS] Berhasil burn token & reclaim +${burnRes.reclaimedSol.toFixed(4)} SOL dari ${symbol}!`);
            }
          }
          await this.updateWalletReadiness();
        } catch (e: any) {
          this.logActivity(`⚠️ [RENT RECLAIM ERROR] ${e?.message}`);
        }
      }, 3500);
    } catch {}
  }

  private persistActivePosition(): void {
    try {
      writeFileSync(join(this.dataDir, 'active-position.json'), JSON.stringify(this.activePosition, null, 2), 'utf8');
    } catch {}
  }

  public async stop(): Promise<void> {
    if (!this.isRunning) return;
    this.isRunning = false;

    if (this.pollIntervalTimer) clearInterval(this.pollIntervalTimer);
    if (this.positionMonitorTimer) clearInterval(this.positionMonitorTimer);
    if (this.walletCheckTimer) clearInterval(this.walletCheckTimer);
    if (this.onceTimeoutTimer) clearTimeout(this.onceTimeoutTimer);
    if (this.settingsWatcherTimer) clearInterval(this.settingsWatcherTimer);
    if (this.rpcWsPingTimer) clearInterval(this.rpcWsPingTimer);

    if (this.rpcWs) {
      try { this.rpcWs.terminate(); } catch {}
      this.rpcWs = null;
    }

    if (this.activePosition) {
      await this.closePosition('RUNNER_SHUTDOWN');
    }

    if (this.browser) {
      try {
        await this.browser.close();
      } catch {}
    }

    this.logActivity(`🛑 Flash Syndicate Runner berhenti.`);
  }
}

// CLI Entrypoint
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const dryRun = !args.includes('--real');
  const onceArg = args.find((a) => a.startsWith('--once='));
  const onceSeconds = onceArg ? parseInt(onceArg.split('=')[1], 10) : undefined;
  const stakeArg = args.find((a) => a.startsWith('--stake='));
  const stakeSol = stakeArg ? parseFloat(stakeArg.split('=')[1]) : undefined;

  const runner = new FlashSyndicateRunner({
    dryRun,
    onceSeconds,
    stakeSol,
  });

  const shutdown = async () => {
    console.log('\n[SIGNAL] Menerima sinyal terminasi...');
    await runner.stop();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  runner.start().catch((err) => {
    console.error('Fatal Runner Error:', err);
    process.exit(1);
  });
}
