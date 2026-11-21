import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface SmartMoneyTradeEvent {
  chain: string;
  side: 'buy' | 'sell';
  maker: string;
  timestamp: number;
  mint: string;
  symbol: string;
  tokenName: string;
  amountUsd: number;
  priceUsd: number;
  balance: number;
  isOpenOrClose: boolean;
  tags: string[];
  raw?: any;
}

export interface ConvergenceSignal {
  mint: string;
  symbol: string;
  tokenName: string;
  firstObservedAt: number;
  detectedAt: number;
  uniqueMakersCount: number;
  makers: string[];
  totalBuyUsd: number;
  avgPriceUsd: number;
  latestPriceUsd: number;
  tradesCount: number;
  cadenceGapMs?: number;
  trades: SmartMoneyTradeEvent[];
}

const BLACKLIST_SYMBOLS = new Set([
  'SOL', 'WSOL', 'USDC', 'USDT', 'USDS', 'EURC', 'WBTC', 'WETH', 'JUP', 'RAY', 'BONK', 'WIF'
]);

export class SmartMoneyConvergenceRadar {
  private recentBuysByMint: Map<string, SmartMoneyTradeEvent[]> = new Map();
  private recentSellsByMint: Map<string, SmartMoneyTradeEvent[]> = new Map();
  private triggeredMintsCooldown: Map<string, number> = new Map();
  private rawEventsLogPath: string;
  private convergenceLogPath: string;
  private onConvergenceCallback?: (signal: ConvergenceSignal) => void;
  private onSellCallback?: (mint: string, event: SmartMoneyTradeEvent) => void;

  // Konfigurasi Parameter Konvergensi (Konsensus)
  public readonly WINDOW_MS = 180 * 1000; // 3 Menit sliding window
  public readonly MIN_MAKERS = 2;         // Minimal 2 Smart Degen unik
  public readonly MIN_SINGLE_USD = 30.0;  // Minimal $30 per trade (abaikan micro-dust)
  public readonly MIN_TOTAL_USD = 100.0;  // Minimal akumulasi $100 total
  public readonly MAX_CADENCE_GAP_MS = 2500; // ⚡ Cadence Serentak: Maksimal 2.5 detik antara Dompet 1 & Dompet 2
  public readonly COOLDOWN_MS = 10 * 60 * 1000; // Cooldown 10 menit per mint agar tidak spam sinyal berulang

  public totalEventsIngested = 0;
  public totalBuys = 0;
  public totalSells = 0;
  public totalConvergencesDetected = 0;

  constructor(options: {
    dataDir: string;
    onConvergence?: (signal: ConvergenceSignal) => void;
    onSell?: (mint: string, event: SmartMoneyTradeEvent) => void;
  }) {
    const dataDir = options.dataDir;
    if (!existsSync(dataDir)) {
      mkdirSync(dataDir, { recursive: true });
    }
    this.rawEventsLogPath = join(dataDir, 'smartmoney-native-events.jsonl');
    this.convergenceLogPath = join(dataDir, 'smartmoney-convergence-events.jsonl');
    this.onConvergenceCallback = options.onConvergence;
    this.onSellCallback = options.onSell;
  }

  public setOnConvergence(cb: (signal: ConvergenceSignal) => void): void {
    this.onConvergenceCallback = cb;
  }

  public setOnSell(cb: (mint: string, event: SmartMoneyTradeEvent) => void): void {
    this.onSellCallback = cb;
  }

  /**
   * Ingest raw payload dari channel 'smartmoney_wallet_activity'
   */
  public ingestRawMessage(rawPayload: any): void {
    const items = Array.isArray(rawPayload?.data) ? rawPayload.data : (Array.isArray(rawPayload) ? rawPayload : [rawPayload]);

    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      this.totalEventsIngested++;

      const side: 'buy' | 'sell' = String(item.s || item.event || '').toLowerCase() === 'sell' ? 'sell' : 'buy';
      const mint = String(item.a || item.address || item.mint || '').trim();
      const symbol = String(item.tsl || item.symbol || item.token_symbol || 'UNKNOWN').trim();
      const tokenName = String(item.tkn || item.name || item.token_name || '').trim();
      const maker = String(item.m || item.maker || item.wallet || '').trim();
      const amountUsd = Number(item.au || item.amount_usd || item.usd || 0);
      const priceUsd = Number(item.pu || item.price_usd || item.price || 0);
      const balance = Number(item.b || item.balance || 0);
      const isOpenOrClose = item.ooc === 1 || item.is_open_or_close === 1;
      const tags = Array.isArray(item.tgs) ? item.tgs : (Array.isArray(item.tags) ? item.tags : []);
      const ts = Number(item.ts || item.t) ? Number(item.ts || item.t) * 1000 : Date.now();

      if (!mint || mint.length < 32) continue;
      if (BLACKLIST_SYMBOLS.has(symbol.toUpperCase())) continue;

      const event: SmartMoneyTradeEvent = {
        chain: String(item.c || 'sol'),
        side,
        maker,
        timestamp: ts,
        mint,
        symbol,
        tokenName,
        amountUsd,
        priceUsd,
        balance,
        isOpenOrClose,
        tags,
      };

      if (side === 'buy') {
        this.totalBuys++;
      } else {
        this.totalSells++;
        // Catat transaksi SELL dari Smart Money untuk proteksi Anti-Early-Dump
        let sellList = this.recentSellsByMint.get(mint) || [];
        sellList.push(event);
        const cutoff = Date.now() - this.WINDOW_MS;
        this.recentSellsByMint.set(mint, sellList.filter(s => s.timestamp >= cutoff));
        this.onSellCallback?.(mint, event);
      }

      // 1. Simpan raw log terarsip untuk analisa historis
      this.logRawEvent(event);

      // 2. Evaluasi konvergensi jika ada transaksi BUY yang memenuhi ukuran minimum
      if (side === 'buy' && amountUsd >= this.MIN_SINGLE_USD) {
        this.evaluateBuyConvergence(event);
      }
    }
  }

  private logRawEvent(event: SmartMoneyTradeEvent): void {
    try {
      appendFileSync(this.rawEventsLogPath, JSON.stringify(event) + '\n', 'utf8');
    } catch (e) {
      console.error('[SMART-RADAR] Gagal menulis raw event log:', e);
    }
  }

  private logConvergenceEvent(sig: ConvergenceSignal): void {
    try {
      appendFileSync(this.convergenceLogPath, JSON.stringify(sig) + '\n', 'utf8');
    } catch (e) {
      console.error('[SMART-RADAR] Gagal menulis convergence log:', e);
    }
  }

  private evaluateBuyConvergence(event: SmartMoneyTradeEvent): void {
    const now = Date.now();
    const mint = event.mint;

    // Bersihkan cooldown kadaluarsa
    const cooldownUntil = this.triggeredMintsCooldown.get(mint);
    if (cooldownUntil && now < cooldownUntil) {
      return; // Token masih dalam masa cooldown sinyal
    }

    // Ambil atau buat list trade sliding window
    let list = this.recentBuysByMint.get(mint) || [];
    const cutoff = now - this.WINDOW_MS;
    list = list.filter(t => t.timestamp >= cutoff);
    list.push(event);
    this.recentBuysByMint.set(mint, list);

    // 🛡️ FILTER 1: Anti-Wash Trading (Tolak jika ada maker yang memiliki tag 'wash_trader')
    const hasWashTrader = list.some(t => t.tags && t.tags.includes('wash_trader'));
    if (hasWashTrader) {
      return;
    }

    // 🛡️ FILTER 2: Anti-Early-Sell (Tolak jika ada Smart Money yang sudah mulai SELL di token ini)
    const recentSells = (this.recentSellsByMint.get(mint) || []).filter(s => s.timestamp >= cutoff);
    if (recentSells.length > 0) {
      return;
    }

    // Urutkan list berdasarkan timestamp
    list.sort((a, b) => a.timestamp - b.timestamp);

    // Kumpulkan maker unik
    const makerSet = new Set<string>();
    let totalUsd = 0;
    let weightedPriceSum = 0;
    for (const t of list) {
      makerSet.add(t.maker);
      totalUsd += t.amountUsd;
      weightedPriceSum += (t.priceUsd * t.amountUsd);
    }

    const uniqueCount = makerSet.size;

    // Evaluasi Syarat Konvergensi
    if (uniqueCount >= this.MIN_MAKERS && totalUsd >= this.MIN_TOTAL_USD) {
      // 🛡️ FILTER 3: Cadence Serentak (Jeda antara Dompet 1 dan Dompet 2 maksimal 2.5 detik)
      const firstMaker = list[0].maker;
      const secondTrade = list.find(t => t.maker !== firstMaker);
      let cadenceGapMs = 0;
      if (secondTrade) {
        cadenceGapMs = Math.abs(secondTrade.timestamp - list[0].timestamp);
        if (cadenceGapMs > this.MAX_CADENCE_GAP_MS) {
          return; // Gap terlalu lambat (gerakan organik lambat, bukan dorongan serentak bot)
        }
      }

      this.totalConvergencesDetected++;
      this.triggeredMintsCooldown.set(mint, now + this.COOLDOWN_MS);

      const avgPriceUsd = totalUsd > 0 ? (weightedPriceSum / totalUsd) : event.priceUsd;
      const signal: ConvergenceSignal = {
        mint,
        symbol: event.symbol,
        tokenName: event.tokenName,
        firstObservedAt: list[0].timestamp,
        detectedAt: now,
        uniqueMakersCount: uniqueCount,
        makers: Array.from(makerSet),
        totalBuyUsd: totalUsd,
        avgPriceUsd,
        latestPriceUsd: event.priceUsd,
        tradesCount: list.length,
        cadenceGapMs,
        trades: [...list]
      };

      console.log(`\n=========================================================`);
      console.log(`🎯 [SMART MONEY CONVERGENCE DETECTED!] (GOLDEN SMART FILTER PASSED)`);
      console.log(`   Token        : ${signal.symbol} (${mint.slice(0, 8)}...)`);
      console.log(`   Konsensus    : ${uniqueCount} Smart Degen Unik | Cadence Gap: ${(cadenceGapMs / 1000).toFixed(2)}s!`);
      console.log(`   Total Buy    : $${totalUsd.toFixed(2)} USD | Harga Spot: $${event.priceUsd}`);
      console.log(`   Filter Status: Anti-Wash ✓ | 0 Early Sells ✓ | Cadence <= 2.5s ✓`);
      console.log(`   Makers       : ${signal.makers.map(m => m.slice(0, 6) + '..').join(', ')}`);
      console.log(`   Total Buy: $${totalUsd.toFixed(2)} USD | Harga Spot: $${event.priceUsd}`);
      console.log(`   Makers   : ${signal.makers.map(m => m.slice(0, 6) + '..').join(', ')}`);
      console.log(`=========================================================\n`);

      this.logConvergenceEvent(signal);

      if (this.onConvergenceCallback) {
        try {
          this.onConvergenceCallback(signal);
        } catch (e) {
          console.error('[SMART-RADAR] Error onConvergenceCallback:', e);
        }
      }
    }
  }

  public getRecentConvergencesCount(): number {
    return this.totalConvergencesDetected;
  }
}
