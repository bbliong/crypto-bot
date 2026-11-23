import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { getBrowserBuySwapRoute, getBrowserSellSwapRoute, DEFAULT_SWAP_WALLET } from '../src/browser-swap-route.js';
import { FollowerLiveAdapter } from '../src/follower-live-adapter.js';
import { scanEmptyTokenAccounts, reclaimRentForMint, burnAndCloseTokenAccount } from './solana-rent-reclaimer.mjs';

export interface FlashSettings {
  targetDevWallet: string;
  targetMmWallet: string;
  minAddSol: number;
  maxAddSol: number;
  maxEntryDelaySeconds: number;
  stakeSol: number;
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
  pnlPercent: number;
  pnlSol: number;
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
  private isRunning = false;
  private seenAddTxs = new Set<string>();
  private activePosition: FlashPosition | null = null;
  private positionMonitorTimer: NodeJS.Timeout | null = null;
  private pollIntervalTimer: NodeJS.Timeout | null = null;
  private walletCheckTimer: NodeJS.Timeout | null = null;
  private onceTimeoutTimer: NodeJS.Timeout | null = null;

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
    this.logActivity(`⚡ Memulai Flash Syndicate Front-Run Scalper (100% AMM Swap Flow add-fol)...`);
    this.logActivity(`Target Dev: ${this.settings.targetDevWallet}`);
    this.logActivity(`Mode: ${this.settings.dryRun ? '🧪 PAPER QUOTE (Real AMM)' : '⚡ REAL AUTO-BUY'} | Stake: ${this.settings.stakeSol} SOL | TP: +${this.settings.takeProfitPercent}% | Timeout: ${this.settings.hardTimeoutSeconds}s`);

    await this.connectTab();
    this.startDetectionLoop();
    this.startWalletReadinessLoop();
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

      // Trigger user_info fetch agar Bearer Token GMGN langsung tertangkap
      this.page.evaluate(() => {
        try { fetch('/api/v1/user_info', { credentials: 'include' }); } catch {}
      }).catch(() => {});

      this.logActivity(`✅ Tab 2 terhubung ke Chrome CDP & listener swap adapter aktif.`);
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

    this.logActivity(`🛒 [AMM SWAP BUY ROUTE] Mengambil kuotasi rute swap beli asli dari GMGN untuk ${symbol} (${mint.slice(0, 8)}...)...`);

    const buyRoute = await getBrowserBuySwapRoute(
      this.page!,
      mint,
      wallet,
      stakeUsd,
      this.solPriceUsd,
      this.settings.buySlippagePercent,
      3
    );

    let rawBaseUnits = '0';
    let decimals = 6;
    let tokenAmount = 0;
    let entryPriceUsd = (quoteSol / 1e9) * this.solPriceUsd;
    let entryPriceSol = quoteSol / 1e9;
    let exchange = 'meteora';

    if (buyRoute.ok && buyRoute.quote) {
      rawBaseUnits = buyRoute.quote.outAmount || '0';
      decimals = buyRoute.quote.outDecimals ?? 6;
      tokenAmount = Number(rawBaseUnits) / 10 ** decimals;
      if (buyRoute.impliedPriceUsd && buyRoute.impliedPriceUsd > 0) {
        entryPriceUsd = buyRoute.impliedPriceUsd;
        entryPriceSol = entryPriceUsd / this.solPriceUsd;
      }
      if (buyRoute.quote.exchange) exchange = buyRoute.quote.exchange;
      this.logActivity(`✅ [AMM BUY QUOTE OK] Output: ${tokenAmount.toLocaleString()} tokens | Implied: $${entryPriceUsd.toFixed(8)} | AMM: ${exchange} | Latency: ${buyRoute.latencyMs}ms`);
    } else {
      this.logActivity(`⚠️ [AMM BUY ROUTE RETRY] Router GMGN belum siap (${buyRoute.error}). Menggunakan basis kalkulasi pool awal untuk fast entry...`);
      tokenAmount = this.settings.stakeSol / entryPriceSol;
      rawBaseUnits = Math.floor(tokenAmount * 10 ** decimals).toString();
    }

    // Eksekusi Real Order (jika bukan dryRun)
    if (!this.settings.dryRun && buyRoute.ok && buyRoute.routeData) {
      this.logActivity(`⚡ [REAL ORDER SUBMIT] Mengirim real swap buy ke GMGN API /mrtapi/v2/swap_batch_order...`);
      const submitRes = await this.liveAdapter.submitSwapOrder(this.page!, {
        side: 'BUY',
        mint,
        wallet,
        amountBaseUnits: buyRoute.quote?.inAmount || Math.floor(this.settings.stakeSol * 1e9).toString(),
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
      this.logActivity(`[REAL ORDER RES] Status: ${submitRes.ok ? 'SUKSES' : 'GAGAL'} | Hash/Order: ${submitRes.hash || submitRes.orderId || submitRes.error}`);
    }

    this.activePosition = {
      mint,
      symbol,
      poolAddress: buyRoute.resolvedPairAddress || undefined,
      entryTime: Date.now(),
      entryPriceSol,
      entryPriceUsd,
      stakeSol: this.settings.stakeSol,
      tokenAmount,
      rawBaseUnits,
      decimals,
      wallet,
      peakPriceUsd: entryPriceUsd,
      peakPnlPercent: 0,
      lastQuoteTime: Date.now(),
      routeData: buyRoute.routeData,
    };

    this.logActivity(`🎯 [FAST ENTRY CONFIRMED] ${symbol} | Mint: ${mint} | Stake: ${this.settings.stakeSol} SOL | Price: $${entryPriceUsd.toFixed(8)} | T+${delaySec}s`);
    this.persistActivePosition();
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
    this.logActivity(`[FLASH TICK] +${elapsedSec}s | ${pos.symbol} | Price: $${currentPriceUsd.toFixed(8)} | PnL: ${sign}${pnlPercent.toFixed(1)}% (${sign}${pnlSol.toFixed(4)} SOL) | Peak: +${pos.peakPnlPercent.toFixed(1)}%`);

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
      pnlPercent: Number(finalPnlPercent.toFixed(2)),
      pnlSol: Number(finalPnlSol.toFixed(4)),
      exitReason: reason,
      dryRun: this.settings.dryRun,
      reclaimRentDone: false,
    };

    const sign = finalPnlPercent >= 0 ? '+' : '';
    this.logActivity(`🏁 [POSITION CLOSED] ${pos.symbol} | Reason: ${reason} | Durasi: ${elapsedSec}s | PnL: ${sign}${finalPnlPercent.toFixed(1)}% (${sign}${finalPnlSol.toFixed(4)} SOL)`);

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
      // Beri jeda 3 detik agar transaksi sell blockchain confirm
      setTimeout(async () => {
        try {
          const res = await reclaimRentForMint(mint, wallet);
          if (res?.ok) {
            this.logActivity(`✅ [RENT RECLAIMED] Berhasil menutup akun token ${symbol} & mengembalikan ~0.002 SOL rent ke wallet! (Tx: ${res.signature || 'OK'})`);
          } else {
            await burnAndCloseTokenAccount(mint, wallet).catch(() => {});
          }
          await this.updateWalletReadiness();
        } catch {}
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

    if (this.activePosition) {
      await this.closePosition('RUNNER_SHUTDOWN');
    }

    if (this.page && !this.page.isClosed()) {
      try {
        await this.page.close();
        this.logActivity(`Tab 2 (Dev Sindikat) telah ditutup dengan bersih.`);
      } catch {}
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
