import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page, type CDPSession } from 'playwright';

interface FlashSettings {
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
  dryRun: boolean;
}

interface FlashPosition {
  mint: string;
  symbol: string;
  poolAddress?: string;
  entryTime: number;
  entryPriceUsd: number;
  entryPriceSol: number;
  stakeSol: number;
  tokenAmount: number;
  peakPriceUsd: number;
  peakPnlPercent: number;
}

interface FlashTradeRecord {
  mint: string;
  symbol: string;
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
  dryRun: true,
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
  private onceTimeoutTimer: NodeJS.Timeout | null = null;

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
    this.logActivity(`⚡ Memulai Flash Syndicate Front-Run Scalper...`);
    this.logActivity(`Target Dev: ${this.settings.targetDevWallet}`);
    this.logActivity(`Mode: ${this.settings.dryRun ? 'PAPER / DRY-RUN' : 'REAL ORDER'} | Stake: ${this.settings.stakeSol} SOL | TP: +${this.settings.takeProfitPercent}% | Timeout: ${this.settings.hardTimeoutSeconds}s`);

    await this.connectTab();
    this.startDetectionLoop();
  }

  private async connectTab(): Promise<void> {
    try {
      this.browser = await chromium.connectOverCDP(this.cdpEndpoint);
      const contexts = this.browser.contexts();
      this.context = contexts[0] || (await this.browser.newContext());

      const targetUrlPart = `/sol/address/${this.settings.targetDevWallet}`;
      const pages = this.context.pages();
      let tab = pages.find(p => p.url().includes(targetUrlPart));

      if (!tab) {
        this.logActivity(`Tab 2 untuk Dev ${this.settings.targetDevWallet.slice(0, 8)}... belum ada. Membuka tab baru di Chrome 9223...`);
        tab = await this.context.newPage();
        const devUrl = `https://gmgn.ai/sol/address/${this.settings.targetDevWallet}?chain=sol`;
        await tab.goto(devUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
      } else {
        this.logActivity(`Menghubungkan ke Tab 2 eksisting: ${tab.url()}`);
      }

      this.page = tab;
      this.logActivity(`✅ Tab 2 terhubung dan siap memantau aktivitas Dev.`);
    } catch (err: any) {
      this.logActivity(`❌ Gagal menghubungkan ke Chrome CDP: ${err.message}. Mencoba lagi dalam 5 detik...`);
      if (this.isRunning) {
        setTimeout(() => this.connectTab(), 5000);
      }
    }
  }

  private startDetectionLoop(): void {
    if (this.pollIntervalTimer) clearInterval(this.pollIntervalTimer);

    // Initial load: populate seenAddTxs so we do not trigger on past tokens
    this.primeExistingAddTxs();

    this.pollIntervalTimer = setInterval(async () => {
      if (!this.isRunning || !this.page || this.page.isClosed()) return;
      await this.checkDevActivities();
    }, 1500);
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
    } catch (err: any) {
      // Ignore background transient network errors
    }
  }

  private async handleNewPoolDetected(activity: any): Promise<void> {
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

    // Eksekusi Beli Instan (Fast Entry)
    await this.executeEntry(mint, symbol, quoteSol, delaySec);
  }

  private async executeEntry(mint: string, symbol: string, quoteSol: number, delaySec: number): Promise<void> {
    // Estimasi harga awal: Pada 85 SOL untuk 1 Miliar token
    const initialPriceSol = (quoteSol / 1_000_000_000);
    const estSolUsd = 72.0; // Fallback SOL price
    const initialPriceUsd = initialPriceSol * estSolUsd;

    const tokenAmount = this.settings.stakeSol / initialPriceSol;

    this.activePosition = {
      mint,
      symbol,
      entryTime: Date.now(),
      entryPriceSol: initialPriceSol,
      entryPriceUsd: initialPriceUsd,
      stakeSol: this.settings.stakeSol,
      tokenAmount,
      peakPriceUsd: initialPriceUsd,
      peakPnlPercent: 0,
    };

    this.logActivity(`🎯 [FAST ENTRY EXECUTED] ${symbol} | Mint: ${mint} | Stake: ${this.settings.stakeSol} SOL | Est Price: $${initialPriceUsd.toFixed(8)} | Entry at T+${delaySec}s`);

    // Simpan status posisi aktif ke disk
    this.persistActivePosition();

    // Mulai loop pemantau posisi per 1 detik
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
    if (!this.activePosition) return;

    const pos = this.activePosition;
    const elapsedSec = Math.floor((Date.now() - pos.entryTime) / 1000);

    // Ambil harga live via Dexscreener
    let currentPriceUsd = pos.entryPriceUsd;
    let poolFound = false;

    try {
      const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${pos.mint}`, { signal: AbortSignal.timeout(1000) });
      const data = await res.json();
      const pair = data?.pairs?.[0];
      if (pair && pair.priceUsd) {
        currentPriceUsd = parseFloat(pair.priceUsd);
        poolFound = true;
      }
    } catch {}

    const pnlPercent = ((currentPriceUsd - pos.entryPriceUsd) / pos.entryPriceUsd) * 100;

    if (currentPriceUsd > pos.peakPriceUsd) {
      pos.peakPriceUsd = currentPriceUsd;
      pos.peakPnlPercent = pnlPercent;
    }

    const sign = pnlPercent >= 0 ? '+' : '';
    this.logActivity(`[FLASH TICK] +${elapsedSec}s | ${pos.symbol} | Price: $${currentPriceUsd.toFixed(8)} | PnL: ${sign}${pnlPercent.toFixed(1)}% (Peak: +${pos.peakPnlPercent.toFixed(1)}%)`);

    // Evaluasi Aturan Exit:

    // 1. Take Profit Tercapai
    if (pnlPercent >= this.settings.takeProfitPercent) {
      this.logActivity(`🚀 [TAKE PROFIT TRIGGERED] Target +${this.settings.takeProfitPercent}% tercapai (${sign}${pnlPercent.toFixed(1)}%) pada detik ke-${elapsedSec}!`);
      await this.closePosition('TAKE_PROFIT', currentPriceUsd, pnlPercent);
      return;
    }

    // 2. Trailing Stop
    if (pos.peakPnlPercent >= this.settings.trailingStopTriggerPercent) {
      const drawdown = pos.peakPnlPercent - pnlPercent;
      if (drawdown >= this.settings.trailingStopDistancePercent) {
        this.logActivity(`📉 [TRAILING STOP TRIGGERED] Mundur ${drawdown.toFixed(1)}% dari puncak (+${pos.peakPnlPercent.toFixed(1)}% -> ${sign}${pnlPercent.toFixed(1)}%) pada detik ke-${elapsedSec}!`);
        await this.closePosition('TRAILING_STOP', currentPriceUsd, pnlPercent);
        return;
      }
    }

    // 3. Hard Timeout Exit (45 Detik)
    if (elapsedSec >= this.settings.hardTimeoutSeconds) {
      this.logActivity(`⏰ [HARD TIMEOUT EXIT] Batas waktu ${this.settings.hardTimeoutSeconds}s habis! Wajib sell 100% untuk menghindari dev rug.`);
      await this.closePosition('HARD_TIMEOUT_45S', currentPriceUsd, pnlPercent);
      return;
    }

    // 4. Emergency Stop Loss
    if (pnlPercent <= this.settings.emergencyStopLossPercent) {
      this.logActivity(`🛑 [STOP LOSS TRIGGERED] PnL drop ke ${pnlPercent.toFixed(1)}% (<= ${this.settings.emergencyStopLossPercent}%). Menghentikan kerugian.`);
      await this.closePosition('STOP_LOSS', currentPriceUsd, pnlPercent);
      return;
    }
  }

  private async closePosition(reason: string, exitPriceUsd?: number, pnlPercent?: number): Promise<void> {
    if (!this.activePosition) return;

    if (this.positionMonitorTimer) {
      clearInterval(this.positionMonitorTimer);
      this.positionMonitorTimer = null;
    }

    const pos = this.activePosition;
    const exitTime = Date.now();
    const elapsedSec = Math.floor((exitTime - pos.entryTime) / 1000);
    const finalPriceUsd = exitPriceUsd ?? pos.entryPriceUsd;
    const finalPnlPercent = pnlPercent ?? (((finalPriceUsd - pos.entryPriceUsd) / pos.entryPriceUsd) * 100);
    const pnlSol = (pos.stakeSol * finalPnlPercent) / 100;

    const record: FlashTradeRecord = {
      mint: pos.mint,
      symbol: pos.symbol,
      entryTime: pos.entryTime,
      exitTime,
      elapsedSeconds: elapsedSec,
      entryPriceUsd: pos.entryPriceUsd,
      exitPriceUsd: finalPriceUsd,
      stakeSol: pos.stakeSol,
      pnlPercent: finalPnlPercent,
      pnlSol,
      exitReason: reason,
      dryRun: this.settings.dryRun,
    };

    const sign = finalPnlPercent >= 0 ? '+' : '';
    this.logActivity(`🏁 [POSITION CLOSED] ${pos.symbol} | Reason: ${reason} | Durasi: ${elapsedSec}s | PnL: ${sign}${finalPnlPercent.toFixed(1)}% (${sign}${pnlSol.toFixed(3)} SOL)`);

    // Catat ke file trades.jsonl
    try {
      appendFileSync(join(this.dataDir, 'trades.jsonl'), JSON.stringify(record) + '\n', 'utf8');
    } catch {}

    this.activePosition = null;
    this.persistActivePosition();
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
    if (this.onceTimeoutTimer) clearTimeout(this.onceTimeoutTimer);

    if (this.activePosition) {
      await this.closePosition('RUNNER_SHUTDOWN');
    }

    // Tutup hanya Tab 2, tinggalkan Tab 1 (Whale) tetap berjalan
    if (this.page && !this.page.isClosed()) {
      try {
        await this.page.close();
        this.logActivity(`Tab 2 (Dev Sindikat) telah ditutup dengan bersih.`);
      } catch {}
    }

    if (this.browser) {
      try {
        // Disconnect tanpa mematikan browser instance Chrome asli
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
  const onceArg = args.find(a => a.startsWith('--once='));
  const onceSeconds = onceArg ? parseInt(onceArg.split('=')[1], 10) : undefined;
  const stakeArg = args.find(a => a.startsWith('--stake='));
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
