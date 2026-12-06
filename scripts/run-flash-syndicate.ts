import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page, type CDPSession } from 'playwright';
import WebSocket from 'ws';
import { KNOWN_AMM_PROGRAMS } from '../src/dev-wallet-watcher.js';
import { readFactoryGuardConfig, isFactoryCreator, factoryEntryAgeBlockReason, factoryStarterSkip, factoryPositionState, positionPoolAgeExitCapSeconds, FactoryPoolVenueResolver } from './flash-factory-guard.mjs';
import { getBrowserBuySwapRoute, getBrowserSellSwapRoute, DEFAULT_SWAP_WALLET, type SwapRouteResult } from '../src/browser-swap-route.js';
import { FollowerLiveAdapter } from '../src/follower-live-adapter.js';
import { scanEmptyTokenAccounts, reclaimRentForMint, burnAndCloseTokenAccount } from './solana-rent-reclaimer.mjs';
import { getSolanaRpcUrl, getSolanaRpcWsUrl } from './solana-rpc-config.mjs';
import { captureTradePolicy, observeTradePolicy } from './flash-trade-policy-audit.mjs';
import { FlashMetadataStore, symbolKey } from './flash-metadata.mjs';
import { AdaptiveGuardStore, storedFlashTrades, assignEntryGuard } from './flash-adaptive-guards.mjs';
import { BehaviorHistory, D1_REJECTION, d1Enabled, classifyOutcome, creatorForMint, gmgnCreatorFromSecurity, updateShape, seriesStakeFactor } from './flash-adaptive-behavior.mjs';
import { DEV_HOLDING_BAND, readDevHoldingBandConfig, classifyDevHoldingBand, positionHoldSeconds, positionHoldExitReason } from './flash-dev-holding-band.mjs';
import { ReentryHistory, readReentryConfig, createReentryCandidate, reentryBlockReason } from './flash-post-exit-reentry.mjs';
import { ADAPTIVE_ENTRY_WAIT_MS, runAdaptiveEntryWait, adaptiveEntryBlockReason, poolEntryAgeBlockReason } from './flash-adaptive-entry-wait.mjs';
import { DUMP_RECOVERY_EXIT, dumpRecoveryForEntry } from './flash-dump-recovery.mjs';
import { describeSwapRoute, matchesRequestedPool, selectSellQuote } from './flash-swap-route-audit.mjs';
import { createPumpSwapReader, FlashPumpSwapPaper, PAPER_STRESS_PROCEEDS_MULTIPLIER, readPumpSwapPoolBirth } from './flash-pumpswap-paper.mjs';
import { SHADOW_AMM_POLL_MS, POST_EXIT_SHADOW, shouldStartPostExitShadow, shadowRotationMatches, shadowEntryFromTransaction, hasPumpSwapTradeLogs, appendShadowPrice, shadowPriceHistory, saveShadowCheckpoint, loadShadowCheckpoint } from './flash-shadow-lifecycle.mjs';

export interface FlashLaneDefinition {
  id: 'lane1' | 'lane2' | 'lane3' | 'lane4' | 'lane5';
  name: string;
  tag: string;
  description: string;
  tpPercent: number;
  trailingTriggerPercent?: number;
  trailingDistancePercent?: number;
  hardTimeoutSeconds: number;
  stopLossPercent: number;
  zeroLagDevDumpCut: boolean;
}

export interface AdaptiveLanePolicy {
  regime: string;
  updatedAtMs: number;
  updatedAtWib: string;
  nextReviewWib?: string;
  updatedBy: string;
  pauseEntries: boolean;
  allowNoDevStale: boolean;
  allowModeA?: boolean;
  allowModeB?: boolean;
  enableStall4sGuard?: boolean;
  wsGateMaxPoolAgeSeconds?: number;
  zeroLagMinBundlerDumpUsd?: number;
  ignorePartialRemoveMinSol?: number;
  tpPercent: number;
  trailingTriggerPercent?: number;
  trailingDistancePercent?: number;
  hardTimeoutSeconds: number;
  maxPoolAgeSeconds: number;
  stopLossPercent: number;
  reason: string;
  planSummary: string;
}

interface TradePolicySnapshot extends Partial<AdaptiveLanePolicy> {
  capturedAtMs: number;
}

interface AdaptiveEntryWaitAudit {
  entryClass?: string;
  id: string;
  mint: string;
  symbol: string;
  rulesPassedAtMs: number;
  delayMs: number;
  phase?: string;
  cancelledFromPhase?: string;
  reason?: string;
  scenario?: 'PUMPSWAP_POOL_AGE';
  ageAtRejection?: { originAtMs?: number; observedAgeSeconds: number | null; gateSeconds: number; maxPoolAgeSeconds: number };
  waitStartedAtMs?: number;
  waitCompletedAtMs?: number;
  recheckedAtMs?: number;
  quoteRequestedAtMs?: number;
  quoteReceivedAtMs?: number;
  firstQuoteRequestedAtMs?: number;
  firstQuoteReceivedAtMs?: number;
  firstValidQuoteAtMs?: number;
  quoteAttempts?: number;
  lastQuoteRoute?: ReturnType<typeof describeSwapRoute>;
  lastQuotePriceUsd?: number | null;
  routeAuditVersion?: number;
  d1Enabled?: boolean;
  enteredAtMs?: number;
  signalToEntryMs?: number;
  recordedAtMs?: number;
}

export const DEFAULT_ADAPTIVE_POLICY: AdaptiveLanePolicy = {
  regime: 'EXTENDED_RUNNER',
  updatedAtMs: Date.now(),
  updatedAtWib: '-',
  updatedBy: 'Default Policy',
  pauseEntries: false,
  allowNoDevStale: false,
  allowModeA: true,
  allowModeB: false,
  enableStall4sGuard: false,
  wsGateMaxPoolAgeSeconds: 90,
  zeroLagMinBundlerDumpUsd: 1000,
  ignorePartialRemoveMinSol: 15,
  tpPercent: 150.0,
  trailingTriggerPercent: 0,
  trailingDistancePercent: 0,
  hardTimeoutSeconds: 295,
  maxPoolAgeSeconds: 315,
  stopLossPercent: -25.0,
  reason: 'Default EXTENDED_RUNNER champion (WS Confirmed Mode-A only, Cap 315s, TP +150%, No-Trail, SL -25%, Stall4s OFF)',
  planSummary: 'TP +150%, No-Trail, TO 295s (Cap 315s), WS Confirmed Only, Gate 90s, Stall4s OFF, SL -25%',
};

export const LANES: Record<string, FlashLaneDefinition> = {
  lane1: {
    id: 'lane1',
    name: '⚡ Lane 1: Flash Front-Run Scalper',
    tag: 'SCALPER_35',
    description: 'TP +35% · Hard Timeout 45s · Stop Loss -15%',
    tpPercent: 35.0,
    hardTimeoutSeconds: 45,
    stopLossPercent: -15.0,
    zeroLagDevDumpCut: false,
  },
  lane2: {
    id: 'lane2',
    name: '🚀 Lane 2: Moonbag Trailing Runner',
    tag: 'TRAILING_RUNNER',
    description: 'TP +100% · Trailing 8% post-25% · Timeout 60s',
    tpPercent: 100.0,
    trailingTriggerPercent: 25.0,
    trailingDistancePercent: 8.0,
    hardTimeoutSeconds: 60,
    stopLossPercent: -15.0,
    zeroLagDevDumpCut: false,
  },
  lane3: {
    id: 'lane3',
    name: '🛡️ Lane 3: Anti-Rug Sentinel',
    tag: 'ZERO_LAG_GUARD',
    description: 'Zero-Lag Dump Protector (<100ms) · TP +14% · Fast Timeout 18s',
    tpPercent: 14.0,
    hardTimeoutSeconds: 18,
    stopLossPercent: -12.0,
    zeroLagDevDumpCut: true,
  },
  lane4: {
    id: 'lane4',
    name: '🧪 Lane 4: Scalper No-Stale-Dev',
    tag: 'SCALPER_NO_DEV_STALE',
    description: 'A/B Test Lane 1 · Abaikan Stale Dev 100% (LP >55%) · TP +35% · SL -15% · Timeout 45s',
    tpPercent: 35.0,
    hardTimeoutSeconds: 45,
    stopLossPercent: -15.0,
    zeroLagDevDumpCut: false,
  },
  lane5: {
    id: 'lane5',
    name: '🧠 Lane 5: AI Adaptive Regime',
    tag: 'AI_ADAPTIVE',
    description: 'Adaptif dikendalikan AI Model tiap 15m (FAST_RUG / AGGRESSIVE / DBC / STANDBY)',
    tpPercent: DEFAULT_ADAPTIVE_POLICY.tpPercent,
    trailingTriggerPercent: DEFAULT_ADAPTIVE_POLICY.trailingTriggerPercent,
    trailingDistancePercent: DEFAULT_ADAPTIVE_POLICY.trailingDistancePercent,
    hardTimeoutSeconds: DEFAULT_ADAPTIVE_POLICY.hardTimeoutSeconds,
    stopLossPercent: DEFAULT_ADAPTIVE_POLICY.stopLossPercent,
    zeroLagDevDumpCut: true,
  },
};

export interface FlashSettings {
  targetDevWallet: string;
  targetMmWallet?: string;
  minAddSol: number;
  maxAddSol: number;
  maxEntryDelaySeconds: number;
  maxDevHoldingPercent: number; // Batas maksimal kepemilikan Dev (default 55.0%)
  stakeUsd: number;
  activeRealLane: 'lane1' | 'lane2' | 'lane3' | 'lane4' | 'lane5' | 'ALL_REAL' | 'DRY_RUN';
  dryRun: boolean;
  enabled: boolean;
  maxRealBuys?: number;        // Batas maksimal eksekusi Real Buy (0 atau undefined = Tanpa Batas / Unlimited)
  realBuysCount?: number;      // Counter real buy yang sudah dieksekusi
  autoReclaimRent: boolean;
  buySlippagePercent: number;
  sellSlippagePercent: number;
  priorityFeeSol: number;
  tipFeeSol: number;
}

export interface PriceSnapshot {
  observedAtMs?: number;
  sec: number;        // detik sejak entry (0, 2, 4, 6, ...)
  priceUsd: number;   // harga swap SELL real dari AMM (bukan WS tick)
  pnlPct: number;     // PnL % relatif terhadap entryPriceUsd
  source: 'AMM' | 'WS'; // AMM = real swap quote, WS = fallback dari GMGN token_stat
}

export interface FlashPosition {
  laneId: string;
  mint: string;
  symbol: string;
  tokenName?: string;
  poolAddress?: string;
  poolCreatedAtMs?: number;        // Timestamp pembuatan pool untuk anchor deadline exit
  entryTime: number;
  entryPriceUsd: number;
  entryPriceSol: number;
  stakeUsd: number;
  stakeSol: number;
  tokenAmount: number;
  rawBaseUnits: string;
  decimals: number;
  wallet: string;
  peakPriceUsd: number;
  peakPnlPercent: number;
  currentPriceUsd?: number;
  currentPnlPercent?: number;
  unrealizedPnlUsd?: number;
  lastQuoteTime: number;
  routeData?: any;
  priceSnapshots: PriceSnapshot[]; // Harga swap real tiap 2 detik
  lastSnapshotSec: number;          // Detik terakhir yang sudah disimpan snapshot-nya
  distributionWaitSeconds?: number; // Detik menunggu pembagian token (0 = instan)
  entryClassification?: string;    // Label: '⚡ INSTANT (0s)' atau '⏳ WATCH WINDOW (Xs)'
  poolMode?: 'MODE_A' | 'MODE_B';  // MODE_A = DAMM v2 Direct (LP <95%), MODE_B = Migrated 55 SOL (LP >=95%)
  shakeoutWatchStartMs?: number;   // Timestamp mulai 6s Shakeout Confirmation setelah tembus Soft SL (-15%)
  shakeoutLowPnlPercent?: number;  // Titik PnL terendah selama 6s Shakeout Watch
  shakeoutBundlerNetSol?: number;  // Net buy/sell SOL bundler sindikat selama 6s Shakeout Watch
  shakeoutLeadSoldSol?: number;    // Total SOL yang dijual Lead MM selama 6s Shakeout Watch
  shakeoutTriggeredBySniper?: boolean;
  lastSniperDumpAtMs?: number;     // Timestamp dump besar (>=5 SOL) dari sniper 3azG8rmt
  lastSniperDumpSol?: number;
  isRealBuy?: boolean;             // Menandakan apakah posisi ini benar-benar dibeli dengan SOL riil
  realBalanceSynced?: boolean;     // True jika saldo token riil on-chain pasca-buy sudah tersinkron di background
  realOrderId?: string | null;
  realTxHash?: string | null;
  simStakeUsd?: number;            // Simulasi Price 2 (default $5) via Router Swap AMM asli (tanpa auto-buy)
  simRawBaseUnits?: string;
  simEntryPriceUsd?: number;
  behaviorState?: ReturnType<BehaviorHistory['snapshot']> & {
    selectedClass: string; effectiveParams: Record<string, unknown>;
    entryClass?: string; devHoldingPct?: number;
    parentExitReason?: string; parentPnl?: number;
    reentryPoolAgeCapSeconds?: number;
    factoryPool?: boolean;
    factoryExitCapSeconds?: number;
    factoryPoolAgeCapSeconds?: number;
    factoryVenueProgram?: string | null;
    seriesStakeFactor: number;
  };
  entryClass?: string;
  parentExitReason?: string;
  parentPnl?: number;
  allowRealOrder?: boolean;
  devHoldingPct?: number;
  devHoldingBand?: NonNullable<ReturnType<typeof classifyDevHoldingBand>>;
  shapeSoFar?: Record<number, string | null>;
  adaptiveGuard?: any;
  adaptiveEntryWait?: AdaptiveEntryWaitAudit;
  adaptiveDumpRecovery?: NonNullable<ReturnType<typeof dumpRecoveryForEntry>> & { chartPool?: string };
  adaptivePolicyEntry?: TradePolicySnapshot;
  adaptivePolicyTimeline?: TradePolicySnapshot[];
}

interface WsPoolTracker {
  devHoldingBandConfig?: ReturnType<typeof readDevHoldingBandConfig>;
  devHoldingBand?: NonNullable<ReturnType<typeof classifyDevHoldingBand>>;
  creatorId?: string;
  mint: string;
  poolCreatedAtMs: number;
  initLpPct: number;
  currentLpPct: number;
  initPostLeadMm: boolean;
  isPumpSwap?: boolean;
  pumpSwapPoolAddress?: string;
  leadMmBuySol: number;
  buyCount: number;
  sellCount: number;
  addBuySol: number;
  addSellSol: number;
  uniqueBuyers: Set<string>;
  syndicateBundlers: Set<string>;
  seenHashes: Set<string>;
  removed: boolean;
}

interface ShadowRejectedWatch {
  reentry?: ReturnType<typeof createReentryCandidate>;
  reentryPriceUsd?: number;
  mint: string;
  symbol: string;
  poolCreatedAtMs: number;
  rejectedAtMs: number;
  rejectReason: string;
  initLpPct: number;
  minLpPct: number;
  currentLpPct: number;
  buyCount: number;
  sellCount: number;
  addBuySol: number;
  addSellSol: number;
  uniqueBuyers: Set<string>;
  syndicateBundlers: Set<string>;
  seenHashes: Set<string>;
  firstPriceUsd: number | null;
  peakPriceUsd: number;
  lastPriceUsd: number | null;
  lastSnapSec: number;
  priceSnapshots: Array<{ sec: number; priceUsd: number; pnlPct: number }>;
  firstAmmPriceUsd: number | null;
  peakAmmPriceUsd: number;
  ammSnapshots: Array<{ sec: number; priceUsd: number; pnlPct: number; error?: string }>;
  ammPoller: NodeJS.Timeout | null;
  ammInFlight: boolean;
  ammNoRouteCount: number;
  removed: boolean;
  removedAtSec: number | null;
  timer: NodeJS.Timeout | null;
  originEntryAtMs?: number;
  wsSampleCount: number;
  ammSampleCount: number;
  lastAmmAtMs: number | null;
  lpRemovalObserved: boolean;
  endContext?: any;
}

interface ReentryAttempt {
  watch: ShadowRejectedWatch;
  candidate: NonNullable<ReturnType<typeof createReentryCandidate>>;
  tracker: WsPoolTracker;
}

export interface FlashTradeRecord {
  laneId: string;
  laneName: string;
  mint: string;
  symbol: string;
  tokenName?: string;
  wallet: string;
  entryTime: number;
  exitTime: number;
  poolCreatedAtMs?: number;
  elapsedSeconds: number;
  entryPriceUsd: number;
  exitPriceUsd: number;
  stakeUsd: number;
  stakeSol: number;
  pnlPercent: number;
  pnlUsd: number;
  pnlSol: number;
  exitReason: string;
  dryRun: boolean;
  isRealTrade?: boolean;
  reclaimRentDone?: boolean;
  behaviorState?: FlashPosition['behaviorState'];
  entryClass?: FlashPosition['entryClass'];
  parentExitReason?: string;
  parentPnl?: number;
  devHoldingPct?: FlashPosition['devHoldingPct'];
  devHoldingBand?: FlashPosition['devHoldingBand'];
  behaviorOutcome?: string | null;
  shapeSoFar?: FlashPosition['shapeSoFar'];
  adaptiveGuard?: any;
  adaptiveEntryWait?: AdaptiveEntryWaitAudit;
  adaptiveDumpRecovery?: FlashPosition['adaptiveDumpRecovery'];
  adaptivePolicyEntry?: TradePolicySnapshot;
  adaptivePolicyExit?: TradePolicySnapshot;
  adaptivePolicyTimeline?: TradePolicySnapshot[];
  priceSnapshots?: PriceSnapshot[]; // Harga swap AMM real tiap 2 detik selama posisi aktif
  distributionWaitSeconds?: number;
  entryClassification?: string;
  simRouterStakeUsd?: number;       // Modal simulasi Price 2 ($5) yang di-quote ke router swap AMM asli
  simRouterEntryPriceUsd?: number;
  simRouterExitPriceUsd?: number;
  simRouterPnlPercent?: number;
  simRouterPnlUsd?: number;
}

export interface LaneState {
  id: string;
  name: string;
  tag: string;
  description: string;
  initialCash: number;
  availableCash: number;
  investedCash: number;
  realizedPnl: number;
  wins: number;
  losses: number;
  totalTrades: number;
  winRate: number;
  openPosition: FlashPosition | null;
  closedTrades: FlashTradeRecord[];
  recentLogs: string[];
  lastTickLogAt?: number;
}

export interface RaceEntrant {
  wallet: string;
  label: string;
  role: 'LEAD_MM' | 'DEV' | 'BUNDLER';
  sig: string;
  timestamp: number;
  offsetMs: number;
  rank: number;
}

export interface RaceWave {
  waveId: string;
  startTime: number;
  lastEventTime: number;
  entrants: RaceEntrant[];
  seenWallets: string[];
}

export interface MonitoredSyndicateWallet {
  addr: string;
  label: string;
  role: 'LEAD_MM' | 'DEV' | 'BUNDLER';
  pumpSwapBuyOnly?: boolean;
}

export const KNOWN_SYNDICATE_WALLETS: MonitoredSyndicateWallet[] = [
  // Anchor Whales & Leaders
  { addr: 'F393sG5z8sjAWMTehMnpPizNKfkTYMoieXuYQRwrXyUk', label: '🌟 Lead MM Whale (Anchor)', role: 'LEAD_MM' },
  { addr: '3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34', label: '🐋 Whale Sniper (3azG8rmt)', role: 'LEAD_MM' },
  { addr: 'ATu8Mgp13GaGFy2CTqBKVGi3FdUX2gZUFznorkh53k7i', label: '🌟 Lead PumpSwap (ATu8Mgp1)', role: 'LEAD_MM', pumpSwapBuyOnly: true },

  // Dev Wallets (Rotational Creators)
  { addr: 'DdbLYwpNQYhs28khLE28D8JYyWCL9XkpXzgu1r8estVd', label: '🛠️ Dev 19 (Active)', role: 'DEV' },
  { addr: 'GSd73A77eZZUCcaYF6fvWBQRGNvGk991QCdBbhPftKeh', label: '🛠️ Dev 18 (Active)', role: 'DEV' },
  { addr: 'E5ZCwnz1gUcpsjpjiuzdDPU4pp7AwwKp9agVT5wuCvjy', label: '🛠️ Dev 17 (Active Rotation)', role: 'DEV' },
  { addr: 'GPGMeFowdfqoRW3kAxXWMhPpuSZ43kzCafUFuavmdakr', label: '🛠️ Dev 16 (Active)', role: 'DEV' },
  { addr: 'AJuAEVAJ5z2yyz1R2vxUpo5LaBsfMpkQc4d28agcvSRa', label: '🛠️ Dev 2 (Active Today)', role: 'DEV' },
  { addr: 'CM6dzYKMru3ewtoR737ZyesGfyFobc5tA9AJKYYrHCpG', label: '🛠️ Dev 1 (Old Dormant)', role: 'DEV' },
  { addr: '7J3b2sruLiMpqDFE7wynuZxXJDteQMSYiTJZmo5gPqjx', label: '🛠️ Dev 4 (DAMM v2 Creator)', role: 'DEV' },
  { addr: 'BvhEc2FphKVWCXuo4zVHUCDjNynZPr4DeR5qurumLBH7', label: '🛠️ Dev 5 (DAMM v2 Night Creator)', role: 'DEV' },
  { addr: 'GiCw479Kttyqt1iqPAaiVMP2cEXGLHqEXcPZNp2ctVc2', label: '🛠️ Dev 6 (DAMM v2 Late-Night Creator)', role: 'DEV' },
  { addr: 'B7ghADk8orw7uxoNRtzyyzpoVbNs3q9CuDW4TivFSPoc', label: '🛠️ Dev 7 (DAMM v2 Morning Creator)', role: 'DEV' },
  { addr: '9E1A9N841pexJxw6mfD5dvsa5aDDBGR2hCoj9TVjoMqR', label: '🛠️ Dev 8 (DAMM v2 Evening Creator)', role: 'DEV' },
  { addr: '8oasXgKUNY8d7erp9Ldq2GEiVfwGthnE8p89iGa16Rrb', label: '🛠️ Dev 9 (DAMM v2 Night Creator)', role: 'DEV' },

  // Tier 3 Core Bundlers (Slot 0 Snipers & Census Bundlers)
  { addr: '7fCCsPR2CosxZSwiSUnrzYzFmMXQ5ShoMLy2nSJ1ep8s', label: '📦 Bundler (7fCCsP)', role: 'BUNDLER' },
  { addr: '24tyPZ6UYfgcqH4z6x7cZsywV2evUBPHwtcWccBJx7FH', label: '📦 Bundler (24tyPZ)', role: 'BUNDLER' },
  { addr: 'cocoEeheHDDSMmqdH5xJN3QN8ZQpYBQF8tBtTeNtkg4', label: '📦 Bundler (cocoEe)', role: 'BUNDLER' },
  { addr: 'dE6UV4r1dMejnYpGJofWmTkWN1W1uYkY6YcXWbWDLLF', label: '📦 Bundler (dE6UV4)', role: 'BUNDLER' },
  { addr: 'DsNKf3BiyJh8UDx4ZkTPd46iWpoczAT1pPBH9iDk8JdB', label: '📦 Bundler (DsNKf3)', role: 'BUNDLER' },
  { addr: '22CztCPo2JtwZVFEZpiNKM82zBbdKvf2V1wHphdAxi5s', label: '📦 Bundler (22CztC)', role: 'BUNDLER' },
  { addr: '3hjMEprQebmmXCq28EMxSFwC1fVYfaNtFJuJHHw6uSf5', label: '📦 Bundler (3hjMEp)', role: 'BUNDLER' },
  { addr: 'c2WV4hAQ5f2teNEkbfNbW1ARou4Mg3pBZ8SjgFWmgYQ', label: '📦 Bundler (c2WV4h)', role: 'BUNDLER' },
  { addr: 'C997Bg42sazfChubec9hHHdZMdyU2B2EcAE3m45aivKh', label: '📦 Bundler (C997Bg)', role: 'BUNDLER' },
  { addr: '9ibxSSLWR4Eiz2qJqnB6Wf31jcrC4q1uBUoKZbYDxaya', label: '📦 Bundler (9ibxSS)', role: 'BUNDLER' },
  { addr: '7SnfJexdm7tCLhuMWgaY1GyRSrFD8Nwod3J55XftLzAe', label: '📦 Bundler (7SnfJe)', role: 'BUNDLER' },
  { addr: '3ViyJHNUrj18cC3TqYSmzXaQm3KrssQZcLuuWKEPeDGp', label: '📦 Bundler (3ViyJH)', role: 'BUNDLER' },
  { addr: 'Er5V34VPP3vayWiGvsbxmoXYPa7o66KMhEu2peFf241G', label: '📦 Bundler (Er5V34)', role: 'BUNDLER' },
  { addr: '6vuQJT7Psjg4JFa4V8U1SvFc8dRCkMYS6LqrugtbGh5t', label: '📦 Bundler (6vuQJT)', role: 'BUNDLER' },
  { addr: '5BwnTXH9af5SUHTdU7FMW9iJZcYHkviXcgi2hXU6kjBT', label: '📦 Bundler (5BwnTX)', role: 'BUNDLER' },
  { addr: 'DqdfbDGHLjosiAgTPoCbFnm6Cpg4nbvHP7tQmUe5ivbh', label: '📦 Bundler (DqdfbD)', role: 'BUNDLER' },
  { addr: '5DcL9VWvThWx1HwmXQAYi4ivxuVan6MsishGpQt9guWZ', label: '📦 Bundler (5DcL9V)', role: 'BUNDLER' },
  { addr: 'B4F8ShfaGPTrZAc686DBVUg1oJEcvEqSvCF337UcDT32', label: '📦 Bundler (B4F8Sh)', role: 'BUNDLER' },
  { addr: '7hm4V7g2hfdmhaA2c6KLnnAoYsp8CvY8B5xYhCbNjppR', label: '📦 Bundler (7hm4V7)', role: 'BUNDLER' },
  { addr: '81AqHk7VWuNoPFRMhUf95hhE6WgFeQ5vfFZRJYfXLybF', label: '📦 Bundler (81AqHk)', role: 'BUNDLER' },
  { addr: '3DRDih4L2NmNQkj5KtS3Jh4ttDghfVSmVQpNroK9x4oB', label: '📦 Bundler (3DRDih)', role: 'BUNDLER' },
  { addr: '5g1mwxRCFcB3PeBkpVRJoB1RH7fwY9ttJm4gAYJrzcf9', label: '📦 Bundler (5g1mwx)', role: 'BUNDLER' },
  { addr: 'YDukYoKDggXdnFzEi3BH1narzRewWRKiFyLRa5JHbFH', label: '📦 Bundler (YDukYo)', role: 'BUNDLER' },
  { addr: '4nHVwiKMPfiYtp8XNUDG6kunmctFhFrzBJ6xP4JCUC4m', label: '📦 Bundler (4nHVwi)', role: 'BUNDLER' },
  // Dev 16 Active Co-MM Bundlers
  { addr: '2t7sStm5d62whLTWL3DbjidpThMASpE71sdDQbou9zhg', label: '📦 Bundler (2t7sSt)', role: 'BUNDLER' },
  { addr: 'GoXcZP8a9w62cSmXArisyapSKNb1or6A2xWuGohTyChb', label: '📦 Bundler (GoXcZP)', role: 'BUNDLER' },
  { addr: 'HL9E6kMpBkqV3ySNLC84pbWeBhPs2w5XLwUDnXaTpPLs', label: '📦 Bundler (HL9E6k)', role: 'BUNDLER' },
  { addr: '3kV14KMEFuEzzR5TgadwvUgp7QeypZuEdo1CH6nwstAc', label: '📦 Bundler (3kV14K)', role: 'BUNDLER' },
  { addr: '55gpRtR1KpexX1Cbh5pk3CsGMrnk5yJdSPrwPsXE237w', label: '📦 Bundler (55gpRt)', role: 'BUNDLER' },
  { addr: 'EXWPVunbsNtWQpXz4jLxx3QxmHwAU6Du3MdrED4fknyC', label: '📦 Bundler (EXWPVu)', role: 'BUNDLER' },
];

const SNIPER_3AZ_WALLET = '3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34';
const LEAD_MM_WALLET = 'F393sG5z8sjAWMTehMnpPizNKfkTYMoieXuYQRwrXyUk';
const SYNDICATE_BUNDLER_SET = new Set(
  KNOWN_SYNDICATE_WALLETS.filter((w) => w.role === 'BUNDLER').map((w) => w.addr)
);
const KNOWN_DEV_SET = new Set(
  KNOWN_SYNDICATE_WALLETS.filter((w) => w.role === 'DEV').map((w) => w.addr)
);

const HIERARCHY_STATE_FILE = fileURLToPath(new URL('../data/syndicate-hierarchy/state.json', import.meta.url));

const CEX_HOT_WALLET_GUARD = new Set([
  'A77HErqtfN1hLLpvZ9pCtu66FEtM8BveoaKbbMoZ4RiR',
  '8DfHuYFv7VQ6wgcGtVDN2vtFn5ezF52hHNtPWYcqm8hU',
  '5WwzkPmveL9NRMQr2F4PzacuSsvWgFyvd5XHKwV5otr9',
  'EAPUDwTgXkhVQqwB1bkE9TUhEMZwft9tEZr9q5TDbz4Y',
  '7fs5cKGNPvgWmALvbHfMmqZpomTjP236JeBuNKNzTWQo',
  'AHjinQ1k15DQjVmvNzZwWd2KjQd9jksKiC9tPuzi99wH',
  '4jsiCdiJP6n6YLXfvDXxktgubcUytHsJxpb2XtvXAYPj',
]);

function readHierarchyDevs(): Array<{ addr: string; label: string }> {
  const res: Array<{ addr: string; label: string }> = [];
  try {
    if (!existsSync(HIERARCHY_STATE_FILE)) return res;
    const data = JSON.parse(readFileSync(HIERARCHY_STATE_FILE, 'utf8'));
    if (Array.isArray(data?.devs)) {
      for (const d of data.devs) {
        if (!d?.addr || CEX_HOT_WALLET_GUARD.has(d.addr) || (Number(d.balanceSol) || 0) >= 2500) continue;
        res.push({ addr: d.addr, label: `🛠️ ${d.label || `Dev ${d.gen || 'Auto'}`}` });
      }
    }
    const actDev = data?.summary?.activeDev;
    if (actDev?.addr && !CEX_HOT_WALLET_GUARD.has(actDev.addr) && (Number(actDev.balanceSol) || 0) < 2500) {
      res.push({ addr: actDev.addr, label: `🛠️ ${actDev.label || 'Dev Active'}` });
    }
  } catch {}
  return res;
}

function getKnownSyndicateDevWallets(targetDev?: string): Set<string> {
  const set = new Set<string>(KNOWN_DEV_SET);
  if (targetDev) set.add(targetDev);
  for (const d of readHierarchyDevs()) set.add(d.addr);
  return set;
}

function getDynamicMonitoredWallets(): MonitoredSyndicateWallet[] {
  const map = new Map<string, MonitoredSyndicateWallet>();
  for (const w of KNOWN_SYNDICATE_WALLETS) map.set(w.addr, w);
  for (const d of readHierarchyDevs()) {
    if (!map.has(d.addr)) {
      map.set(d.addr, { addr: d.addr, label: d.label, role: 'DEV' });
    }
  }
  return Array.from(map.values());
}
const MODE_B_HARD_SL_PERCENT = -28.0;
const SHAKEOUT_WATCH_MS = 6000;

export interface FlashMultiLaneState {
  updatedAt: number;
  solPriceUsd: number;
  adaptivePolicy?: AdaptiveLanePolicy;
  adaptiveGuardConfig?: any;
  adaptiveGuardStatus?: any;
  adaptiveEntryWait?: { delaySeconds: number; pending: AdaptiveEntryWaitAudit[] };
  shadowMonitoring?: { routePollSeconds: number; postExitMaxSeconds: null; active: any[] };
  latestRaceWave?: {
    waveId: string;
    startTime: number;
    entrants: RaceEntrant[];
  };
  lanes: Record<string, LaneState>;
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
  targetDevWallet: 'AJuAEVAJ5z2yyz1R2vxUpo5LaBsfMpkQc4d28agcvSRa',
  targetMmWallet: 'F393sG5z8sjAWMTehMnpPizNKfkTYMoieXuYQRwrXyUk',
  minAddSol: 80.0,
  maxAddSol: 95.0,
  maxEntryDelaySeconds: 15,
  maxDevHoldingPercent: 55.0,
  stakeUsd: 5.0,
  activeRealLane: 'lane1',
  dryRun: true,
  enabled: true,
  maxRealBuys: 0,
  realBuysCount: 0,
  autoReclaimRent: true,
  buySlippagePercent: 15,
  sellSlippagePercent: 20,
  priorityFeeSol: 0.0001,
  tipFeeSol: 0.0001,
};

export class FlashSyndicateRunner {
  private cdpEndpoint: string;
  private dataDir: string;
  private settings: FlashSettings;
  private adaptivePolicy: AdaptiveLanePolicy = { ...DEFAULT_ADAPTIVE_POLICY };
  private autoPromoteInFlight = false;
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private cdp: CDPSession | null = null;
  private isRunning = false;
  private seenAddTxs = new Set<string>();
  private seenRemoveTxs = new Set<string>();
  private seenWsRemoveKeys = new Set<string>();
  private seenRpcSigs = new Set<string>();
  private closingLanes = new Set<string>();
  private enteredMints = new Set<string>();
  private actuallyTradedMints = new Set<string>();
  private retriggerableDevMints = new Map<string, { firstDetectedMs: number; rejectedAtMs: number; reason: string }>();
  private pumpSwapProbeCache = new Map<string, { checkedAt: number }>();
  private subIdToWallet = new Map<number, MonitoredSyndicateWallet>();
  private subscribedAddrs = new Set<string>();
  private pendingSubById = new Map<number, MonitoredSyndicateWallet>();
  private nextRpcSubReqId = 1;
  private currentRaceWave: RaceWave | null = null;
  private processingSigs = new Set<string>();

  // Multi-Lane Parallel States
  private lanes: Record<string, LaneState> = {};
  private detachedPositions: FlashPosition[] = [];
  private closingDetachedKeys = new Set<string>();
  private factoryVenueResolver = new FactoryPoolVenueResolver(async (pool: string) => {
    const response = await fetch(getSolanaRpcUrl(), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getAccountInfo',
        params: [pool, { encoding: 'base64', commitment: 'confirmed' }] }),
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) return null;
    const body = await response.json();
    return body.error ? null : body.result?.value?.owner ?? null;
  }, KNOWN_AMM_PROGRAMS);
  private gmgnCreators = new Map<string, string>();
  private wsPoolTrackers = new Map<string, WsPoolTracker>();
  private shadowRejectedWatches = new Map<string, ShadowRejectedWatch>();
  private shadowActorEntries = new Map<string, any>();
  private pendingAdaptiveEntries = new Map<string, AdaptiveEntryWaitAudit>();
  private pumpSwapPaper?: FlashPumpSwapPaper;
  private lastShadowCheckpointAt = 0;
  private shadowActorCache = new Map<string, MonitoredSyndicateWallet>();
  private shadowActorCacheAt = 0;
  private positionMonitorTimer: NodeJS.Timeout | null = null;
  // Price Snapshot Poller per mint: setiap 2 detik, 1 kali AMM sell quote untuk harga real
  private priceSnapshotTimers = new Map<string, NodeJS.Timeout>();
  // Mutex agar tidak ada 2 snapshot query concurrent untuk mint yang sama
  private snapshotInFlight = new Set<string>();
  private pollIntervalTimer: NodeJS.Timeout | null = null;
  private walletCheckTimer: NodeJS.Timeout | null = null;
  private onceTimeoutTimer: NodeJS.Timeout | null = null;
  private settingsWatcherTimer: NodeJS.Timeout | null = null;
  private tabReloadTimer: NodeJS.Timeout | null = null;
  private lastTabReloadAt = Date.now();
  private tabReloadInFlight = false;
  private rpcWs: WebSocket | null = null;
  private rpcWsPingTimer: NodeJS.Timeout | null = null;
  private subscribedMints = new Set<string>();
  private consecutiveNoRouteMap = new Map<string, number>();
  private isConnecting = false;
  private devPollInFlight = false;
  private lastBalanceCheckAt = 0;
  private lastRentScanAt = 0;

  private metadataStore: any;
  private guardStore: any;
  private behaviorHistory = new BehaviorHistory();
  private reentryHistory = new ReentryHistory();
  private liveAdapter: FollowerLiveAdapter = new FollowerLiveAdapter();
  private currentWallet: string | null = null;
  private currentBalanceSol: number | null = null;
  private solPriceUsd: number = 140.0;
  private reclaimableRentSol: number = 0;
  private emptyAccountsCount: number = 0;

  // CDP Isolation Proxy (Port 9224) untuk memproteksi Tab 1 Whale dari Playwright
  private proxyServer: Server | null = null;
  private proxyWss: WebSocket.Server | null = null;
  private proxyPort: number = 9224;

  constructor(options: {
    cdpEndpoint?: string;
    dataDir?: string;
    dryRun?: boolean;
    stakeUsd?: number;
    onceSeconds?: number;
  } = {}) {
    this.cdpEndpoint = options.cdpEndpoint || process.env.CDP_ENDPOINT || 'http://127.0.0.1:9223';
    this.dataDir = options.dataDir || join(process.cwd(), 'data', 'follower-flash');
    if (!existsSync(this.dataDir)) {
      mkdirSync(this.dataDir, { recursive: true });
    }

    this.metadataStore = new FlashMetadataStore(this.dataDir);
    this.guardStore = new AdaptiveGuardStore(this.dataDir);
    this.settings = this.loadSettings();
    if (options.dryRun !== undefined) this.settings.dryRun = options.dryRun;
    if (options.stakeUsd !== undefined) this.settings.stakeUsd = options.stakeUsd;

    this.loadAdaptivePolicy(false);
    // Bootstrap once from disk, never scan archives on the entry/quote path.
    try {
      for (const trade of storedFlashTrades(this.dataDir)) {
        this.behaviorHistory.observe(trade);
        this.reentryHistory.observe(trade);
      }
      this.behaviorHistory.restoreD1Skips(this.dataDir);
    } catch (error) {
      console.warn('[ADAPTIVE BEHAVIOR] Histori startup tidak lengkap:', error);
    }
    this.initLanes();
    if (this.lanes.lane5.openPosition) this.reentryHistory.observe(this.lanes.lane5.openPosition);
    if (this.lanes.lane5.openPosition) this.behaviorHistory.observe(this.lanes.lane5.openPosition);

    // Prime enteredMints from trades.jsonl jika sudah ada
    const tradesPath = join(this.dataDir, 'trades.jsonl');
    if (existsSync(tradesPath)) {
      try {
        const lines = readFileSync(tradesPath, 'utf8').trim().split('\n').filter(Boolean);
        for (const l of lines) {
          const t = JSON.parse(l);
          if (t.mint) {
            this.enteredMints.add(t.mint);
            this.actuallyTradedMints.add(t.mint);
          }
        }
      } catch {}
    }

    if (options.onceSeconds && options.onceSeconds > 0) {
      this.onceTimeoutTimer = setTimeout(() => {
        console.log(`[FLASH RUNNER] Timer --once=${options.onceSeconds}s selesai. Menghentikan worker...`);
        this.stop();
      }, options.onceSeconds * 1000);
    }
  }

  private initLanes(): void {
    const multiStatePath = join(this.dataDir, 'flash-multi-lane-state.json');
    let loadedState: FlashMultiLaneState | null = null;
    if (existsSync(multiStatePath)) {
      try {
        loadedState = JSON.parse(readFileSync(multiStatePath, 'utf8'));
      } catch {}
    }

    for (const [key, def] of Object.entries(LANES)) {
      if (loadedState?.lanes?.[key]) {
        this.lanes[key] = loadedState.lanes[key];
        this.lanes[key].name = def.name;
        this.lanes[key].tag = def.tag;
        this.lanes[key].description = def.description;
      } else {
        this.lanes[key] = {
          id: def.id,
          name: def.name,
          tag: def.tag,
          description: def.description,
          initialCash: 40.0,
          availableCash: 40.0,
          investedCash: 0,
          realizedPnl: 0,
          wins: 0,
          losses: 0,
          totalTrades: 0,
          winRate: 0,
          openPosition: null,
          closedTrades: [],
          recentLogs: [],
        };
      }
    }

    // Periksa file legacy active-position.json jika ada
    const legacyPosFile = join(this.dataDir, 'active-position.json');
    if (existsSync(legacyPosFile)) {
      try {
        const legacyPos = JSON.parse(readFileSync(legacyPosFile, 'utf8'));
        if (legacyPos && !this.lanes.lane1.openPosition) {
          this.lanes.lane1.openPosition = { ...legacyPos, laneId: 'lane1' };
          this.lanes.lane1.investedCash = legacyPos.stakeUsd || 5.0;
        }
      } catch {}
    }

    this.persistMultiLaneState();
  }

  private loadSettings(): FlashSettings {
    const p = join(this.dataDir, 'flash-settings.json');
    if (existsSync(p)) {
      try {
        const raw = JSON.parse(readFileSync(p, 'utf8'));
        return {
          ...DEFAULT_SETTINGS,
          ...raw,
          stakeUsd: raw.stakeUsd !== undefined ? raw.stakeUsd : (raw.stakeSol ? raw.stakeSol * 140 : 5.0),
          maxRealBuys: raw.maxRealBuys !== undefined ? raw.maxRealBuys : 0,
          realBuysCount: raw.realBuysCount !== undefined ? raw.realBuysCount : 0,
        };
      } catch {}
    }
    return { ...DEFAULT_SETTINGS };
  }

  private persistSettings(): void {
    try {
      writeFileSync(join(this.dataDir, 'flash-settings.json'), JSON.stringify(this.settings, null, 2), 'utf8');
    } catch {}
  }

  private persistMultiLaneState(): void {
    try {
      const state: FlashMultiLaneState = {
        updatedAt: Date.now(),
        solPriceUsd: this.solPriceUsd,
        adaptivePolicy: this.adaptivePolicy,
        adaptiveGuardConfig: this.guardStore?.config,
        adaptiveGuardStatus: this.guardStore?.state?.pendingPostRug,
        adaptiveEntryWait: { delaySeconds: ADAPTIVE_ENTRY_WAIT_MS / 1000, pending: [...this.pendingAdaptiveEntries.values()] },
        shadowMonitoring: {
          routePollSeconds: SHADOW_AMM_POLL_MS / 1000, postExitMaxSeconds: null,
          active: [...this.shadowRejectedWatches.values()].map(w => ({
            mint: w.mint, symbol: w.symbol, reason: w.rejectReason, startedAtMs: w.rejectedAtMs,
            wsSamples: w.wsSampleCount, ammSamples: w.ammSampleCount, lastAmmAtMs: w.lastAmmAtMs,
            lpRemovalObserved: w.lpRemovalObserved,
          })),
        },
        latestRaceWave: this.currentRaceWave ? {
          waveId: this.currentRaceWave.waveId,
          startTime: this.currentRaceWave.startTime,
          entrants: this.currentRaceWave.entrants,
        } : undefined,
        lanes: this.lanes,
      };
      writeFileSync(join(this.dataDir, 'flash-multi-lane-state.json'), JSON.stringify(state, null, 2), 'utf8');
      
      // Update legacy active-position.json to primary lane1's position for backward compatibility
      const l1Pos = this.lanes.lane1?.openPosition || this.lanes.lane2?.openPosition || this.lanes.lane3?.openPosition || null;
      writeFileSync(join(this.dataDir, 'active-position.json'), JSON.stringify(l1Pos, null, 2), 'utf8');
    } catch {}
  }

  private logActivity(msg: string, laneId?: string): void {
    const timeStr = new Date().toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta' });
    const logLine = `[${timeStr}] ${msg}`;
    console.log(logLine);
    try {
      appendFileSync(join(this.dataDir, 'activity.log'), logLine + '\n', 'utf8');
    } catch {}

    if (laneId && this.lanes[laneId]) {
      this.lanes[laneId].recentLogs.push(logLine);
      if (this.lanes[laneId].recentLogs.length > 30) {
        this.lanes[laneId].recentLogs.shift();
      }
    }
  }

  public async start(): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;
    const stakeUsd = this.settings.stakeUsd || 5.0;
    this.logActivity(`⚡ Memulai Flash Syndicate Runner (3 Lane Paralel Bersamaan · 100% Flow Dollar add-fol)...`);
    this.logActivity(`Target Dev: ${this.settings.targetDevWallet}`);
    this.logActivity(`Mode: ${this.settings.dryRun ? '🧪 DRY-RUN (Semua 3 Lane Paralel Simulasi AMM)' : `⚡ REAL AUTO-BUY (On-Chain di ${this.settings.activeRealLane.toUpperCase()})`} | Modal: $${stakeUsd.toFixed(2)} USD/entry`);
    this.logActivity(`⏳ [ADAPTIVE ENTRY WAIT ACTIVE] Lane 5: tunggu ${ADAPTIVE_ENTRY_WAIT_MS / 1000}s sejak rules lolos, cek ulang dan quote baru sebelum entry. Audit: adaptive-entry-waits.jsonl`, 'lane5');
    this.pumpSwapPaper = new FlashPumpSwapPaper({
      read: createPumpSwapReader(getSolanaRpcUrl(), DEFAULT_SWAP_WALLET),
      record: event => this.recordAdaptivePaper(event),
      policy: () => this.adaptivePolicy,
      solUsd: () => this.solPriceUsd > 0 ? this.solPriceUsd : 140,
    });
    if (this.settings.dryRun) {
      this.logActivity('📊 [ADAPTIVE PAPER COMPARISON ACTIVE] GMGN vs quote PumpSwap via RPC. Audit: adaptive-paper-comparison.jsonl', 'lane5');
      this.logActivity(`🛡️ [${DUMP_RECOVERY_EXIT} ACTIVE] Lane 5 paper · drop >20% dalam 60s sebelum entry · exit saat quote SELL mencapai target`, 'lane5');
      this.logActivity('📊 [PUMPSWAP POOL AGE PAPER ACTIVE] Pembanding untuk entry yang batal karena umur. Audit: adaptive-pool-age-paper.jsonl', 'lane5');
    }

    if (this.guardStore.config.enabled) {
      this.logActivity(`🛡️ [ADAPTIVE GUARDS ACTIVE] Simbol pertama ${this.guardStore.config.firstSymbolSeconds}s · Setelah rugpull ${this.guardStore.config.postRugSeconds}s · ${Object.keys(this.guardStore.state.seenSymbols).length} simbol tersimpan · Pemicu tertunda: ${this.guardStore.state.pendingPostRug?.mint || 'tidak ada'}`, 'lane5');
    }
    await this.connectTab();
    this.restoreShadowWatches();
    this.logActivity(`👁️ [SHADOW CONFIG] POST_EXIT: WS sampai pool mati / Dev atau Lead masuk token lain · AMM tiap ${SHADOW_AMM_POLL_MS / 1000}s · tanpa timeout 10m · checkpoint aktif.`);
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

  private async ensureFlashGmgnWs(): Promise<boolean> {
    if (!this.cdp) return false;
    try {
      const expr = `(() => {
        const cur = window.__flashGmgnWs || window.__gmgnWs;
        if (cur && cur.readyState === 1) {
          return Promise.resolve({ ok: true, created: false });
        }
        return new Promise((resolve) => {
          try {
            if (window.__flashGmgnWs) {
              try { window.__flashGmgnWs.close(); } catch {}
            }
            if (window.__flashGmgnHeartbeat) {
              clearInterval(window.__flashGmgnHeartbeat);
            }
            const uuid = Math.random().toString(16).slice(2, 18);
            const url = "wss://ws.gmgn.ai/v2/ws?device_id=2d641f4c-9eb7-4dda-8e7e-9a0e273b7757&tab_id=" + uuid.slice(0, 12) + "&fp_did=53b08a7a5aa335d9621f3643748ed83f&client_id=gmgn_web_20261015-5468-4781410&from_app=gmgn&app_ver=20261015-5468-4781410&tz_name=Asia_Jakarta&tz_offset=25200&app_lang=en-US&os=web&worker=0&uuid=" + uuid + "&reconnect=0";
            const s = new WebSocket(url);
            const timer = setTimeout(() => {
              try { s.close(); } catch {}
              resolve({ ok: false, created: true, reason: "timeout" });
            }, 4000);
            s.onopen = () => {
              clearTimeout(timer);
              window.__flashGmgnWs = s;
              window.__gmgnWs = s;
              window.__flashGmgnHeartbeat = setInterval(() => {
                if (s.readyState === 1) {
                  try { s.send(JSON.stringify({ action: "heartbeat" })); } catch {}
                }
              }, 25000);
              resolve({ ok: true, created: true });
            };
            s.onerror = () => {
              clearTimeout(timer);
              resolve({ ok: false, created: true, reason: "error" });
            };
          } catch (err) {
            resolve({ ok: false, created: false, reason: String(err) });
          }
        });
      })()`;

      const evalRes = await this.cdp.send('Runtime.evaluate', {
        expression: expr,
        awaitPromise: true,
        returnByValue: true,
      }) as any;
      const val = evalRes?.result?.value;
      if (val?.created) {
        this.subscribedMints.clear();
        if (val?.ok) {
          this.logActivity(`🔌 [GMGN WS] Dedicated socket page context tersambung (siap sub-second stream).`);
        } else {
          this.logActivity(`⚠️ [GMGN WS] Gagal sambung dedicated socket: ${val?.reason || 'unknown'}`);
        }
      }
      return Boolean(val?.ok);
    } catch (err: any) {
      this.logActivity(`⚠️ [GMGN WS] Error ensureFlashGmgnWs: ${err?.message || err}`);
      return false;
    }
  }

  private async ensureTokenSubscribed(mint: string, force: boolean = false): Promise<void> {
    if (!mint || !this.cdp) return;
    const ready = await this.ensureFlashGmgnWs();
    if (!ready) {
      this.logActivity(`⚠️ [GMGN WS] Tidak bisa subscribe ${mint.slice(0, 8)}... karena socket belum ready.`);
      return;
    }
    const alreadySubbed = this.subscribedMints.has(mint);
    if (alreadySubbed && !force) return;
    try {
      const mSafe = JSON.stringify(mint);
      const expr = `(() => {
        const ws = window.__flashGmgnWs || window.__gmgnWs;
        if (!ws || ws.readyState !== 1) return false;
        const m = ${mSafe};
        ws.send(JSON.stringify({
          action: 'subscribe',
          channel: 'token_activity',
          f: 'w',
          id: 'sub_act_' + m.slice(0, 8),
          data: [{ chain: 'sol', addresses: m }]
        }));
        ws.send(JSON.stringify({
          action: 'subscribe',
          channel: 'token_activity_info_all',
          f: 'w',
          id: 'sub_act_all_' + m.slice(0, 8),
          data: [{ chain: 'sol', addresses: m }]
        }));
        ws.send(JSON.stringify({
          action: 'subscribe',
          channel: 'token_stat',
          f: 'w',
          id: 'sub_stat_' + m.slice(0, 8),
          data: [{ chain: 'sol', addresses: m }]
        }));
        return true;
      })()`;

      const evalRes = await this.cdp.send('Runtime.evaluate', {
        expression: expr,
        returnByValue: true,
      }) as any;
      const sent = Boolean(evalRes?.result?.value);

      if (sent) {
        this.subscribedMints.add(mint);
        if (!alreadySubbed) {
          this.logActivity(`📡 [GMGN WS] Subscribed sub-second channels (token_activity & token_stat) untuk ${mint.slice(0, 8)}...`);
        }
      } else {
        this.logActivity(`⚠️ [GMGN WS] Gagal subscribe ${mint.slice(0, 8)}... (socket readyState != 1).`);
      }
    } catch (err: any) {
      this.logActivity(`⚠️ [GMGN WS] Exception subscribe ${mint.slice(0, 8)}...: ${err?.message || err}`);
    }
  }

  private attachCdpSocketFrames(cdp: CDPSession): void {
    cdp.on('Network.webSocketFrameReceived', ({ response }) => {
      const payload = response.payloadData;
      if (!payload || !payload.startsWith('{')) return;
      try {
        const msg = JSON.parse(payload);

        // 1. Tangkap aktivitas wallet target dev
        const isWalletChannel = msg.channel === 'following_wallet_activity' ||
          msg.channel === 'wallet_trade_data' ||
          msg.channel === 'wallet_activity_info';
        if (isWalletChannel && Array.isArray(msg.data)) {
          for (const item of msg.data) {
            const maker = item.m || item.maker || item.wallet;
            const entryAction = String(item.s || item.e || item.action || '').toUpperCase();
            if (entryAction === 'BUY' || entryAction === 'ADD') this.observeShadowWalletEntry({
              mint: item.token?.address || item.a, maker, action: entryAction,
              timestamp: item.t || item.timestamp, signature: item.h || item.tx_hash, source: 'GMGN_WALLET_WS',
            });
            if (maker === this.settings.targetDevWallet) {
              const action = String(item.s || item.e || item.action || '').toLowerCase();
              if (action === 'add' || action === 'buy') {
                this.logActivity(`⚡ [GMGN WS WALLET] Dev trade event '${action.toUpperCase()}' terdeteksi di WebSocket!`);
                void this.checkDevActivities();
              }
            }
          }
        }

        // 2. ZERO-LAG WS TICK TRACKER + DUMP PROTECTOR: Hitung manual LP/buyer/SOL & tangkap dump dev/bundler real-time
        if ((msg.channel === 'token_activity' || msg.channel === 'token_activity_info_all') && Array.isArray(msg.data)) {
          for (const act of msg.data) {
            const mint = act.a;
            const ev = String(act.e || '').toLowerCase();
            if (ev === 'buy') this.observeShadowWalletEntry({
              mint, maker: String(act.m || act.wa || act.ad || ''), action: 'BUY',
              timestamp: act.t, signature: act.h || act.tx_hash, source: 'GMGN_TOKEN_WS',
            });

            // 2a. Update pre-entry WebSocket tick-by-tick tracker (0ms API lag)
            const tracker = mint ? this.wsPoolTrackers.get(mint) : undefined;
            if (tracker && (ev === 'buy' || ev === 'sell')) {
              const evKey = act.h || act.tx_hash || `${act.t}_${ev}_${act.m || act.wa || ''}_${act.u || ''}_${act.au || ''}`;
              if (!tracker.seenHashes.has(evKey)) {
                tracker.seenHashes.add(evKey);
                const maker = String(act.m || act.wa || act.ad || '');
                const solUsdRef = this.solPriceUsd > 0 ? this.solPriceUsd : 70;
                const solAmt = Number(act.qa) > 0 ? Number(act.qa) : (Number(act.au || act.u || 0) / solUsdRef);
                // Di GMGN WS payload: `ba` = base token qty, `qa` = SOL qty, `au` = nilai USD
                const tokPct = Number(act.ba) > 0 ? (Number(act.ba) / 1_000_000_000) * 100 : 0;
                const leadMmAddr = this.settings.targetMmWallet || LEAD_MM_WALLET;
                const isLeadMmInitial = maker === leadMmAddr && solAmt >= 20;

                if (ev === 'buy') {
                  if (isLeadMmInitial) {
                    tracker.leadMmBuySol = Math.max(tracker.leadMmBuySol, solAmt);
                  }
                  if (!(isLeadMmInitial && tracker.initPostLeadMm) && tokPct > 0) {
                    tracker.currentLpPct = Math.max(0, tracker.currentLpPct - tokPct);
                  }
                  if (!isLeadMmInitial && maker !== this.settings.targetDevWallet) {
                    tracker.buyCount++;
                    tracker.addBuySol += solAmt;
                    if (maker) {
                      tracker.uniqueBuyers.add(maker);
                      if (SYNDICATE_BUNDLER_SET.has(maker)) {
                        tracker.syndicateBundlers.add(maker);
                      }
                    }
                  }
                } else {
                  if (tokPct > 0) {
                    tracker.currentLpPct = Math.min(100, tracker.currentLpPct + tokPct);
                  }
                  if (maker !== this.settings.targetDevWallet) {
                    tracker.sellCount++;
                    tracker.addSellSol += solAmt;
                  }
                }
              }
            }

            // 2a-shadow. Update passive Shadow Watch untuk token yang ditolak (0ms overhead, untuk backtest akurat)
            const shadow = mint ? this.shadowRejectedWatches.get(mint) : undefined;
            if (shadow && (ev === 'buy' || ev === 'sell')) {
              const evKey = act.h || act.tx_hash || `${act.t}_${ev}_${act.m || act.wa || ''}_${act.u || ''}_${act.au || ''}`;
              if (!shadow.seenHashes.has(evKey)) {
                shadow.seenHashes.add(evKey);
                const maker = String(act.m || act.wa || act.ad || '');
                const solUsdRef = this.solPriceUsd > 0 ? this.solPriceUsd : 70;
                const solAmt = Number(act.qa) > 0 ? Number(act.qa) : (Number(act.au || act.u || 0) / solUsdRef);
                const tokPct = Number(act.ba) > 0 ? (Number(act.ba) / 1_000_000_000) * 100 : 0;
                const leadMmAddr = this.settings.targetMmWallet || LEAD_MM_WALLET;
                const isLeadMmInitial = maker === leadMmAddr && solAmt >= 20;
                if (ev === 'buy') {
                  if (tokPct > 0) {
                    shadow.currentLpPct = Math.max(0, shadow.currentLpPct - tokPct);
                    shadow.minLpPct = Math.min(shadow.minLpPct, shadow.currentLpPct);
                  }
                  if (!isLeadMmInitial && maker !== this.settings.targetDevWallet) {
                    shadow.buyCount++;
                    shadow.addBuySol += solAmt;
                    if (maker) {
                      shadow.uniqueBuyers.add(maker);
                      if (SYNDICATE_BUNDLER_SET.has(maker)) shadow.syndicateBundlers.add(maker);
                    }
                  }
                } else {
                  if (tokPct > 0) shadow.currentLpPct = Math.min(100, shadow.currentLpPct + tokPct);
                  if (maker !== this.settings.targetDevWallet) {
                    shadow.sellCount++;
                    shadow.addSellSol += solAmt;
                  }
                }
                const actPrice = Number(act.p || 0);
                if (actPrice > 0) this.recordShadowPriceTick(shadow, actPrice);
              }
            }

            // 2a-bis. EMERGENCY LP REMOVE (Anti Partial-Decoy): verifikasi apakah tarikan LP benar-benar Full Rug (>= 15 SOL / RemoveAllLiquidity)
            if (mint && (ev === 'remove' || ev === 'remove_liquidity')) {
              void this.handleWsRemoveLiquidityEvent(mint, ev, act);
            }

            // 2a-ter. Tracking Sniper 3azG8rmt & Flow Bundler/Lead untuk posisi aktif (Two-Tier Shakeout Watch Mode B)
            if (mint && (ev === 'buy' || ev === 'sell')) {
              const maker = String(act.m || act.wa || act.ad || '');
              const solUsdRef = this.solPriceUsd > 0 ? this.solPriceUsd : 70;
              const solAmt = Number(act.qa) > 0 ? Number(act.qa) : (Number(act.au || act.u || 0) / solUsdRef);
              if (maker && solAmt > 0) {
                const openMatching: FlashPosition[] = [];
                for (const lane of Object.values(this.lanes)) {
                  if (lane.openPosition && lane.openPosition.mint === mint) openMatching.push(lane.openPosition);
                }
                for (const dPos of this.detachedPositions) {
                  if (dPos.mint === mint) openMatching.push(dPos);
                }
                if (openMatching.length > 0) {
                  if (maker === SNIPER_3AZ_WALLET && ev === 'sell' && solAmt >= 5.0) {
                    const nowMs = Date.now();
                    let loggedSniper = false;
                    for (const pos of openMatching) {
                      if (!pos.lastSniperDumpAtMs || nowMs - pos.lastSniperDumpAtMs > 1500) {
                        pos.lastSniperDumpAtMs = nowMs;
                        pos.lastSniperDumpSol = solAmt;
                        if (!loggedSniper) {
                          loggedSniper = true;
                          this.logActivity(`🐋 [SNIPER 3azG8r DUMP] ${pos.symbol}: 3azG8rmt menjual -${solAmt.toFixed(1)} SOL (siaga Shakeout Watch 6s jika menyentuh Soft SL).`);
                        }
                      }
                    }
                  }
                  const isBundler = SYNDICATE_BUNDLER_SET.has(maker);
                  const isLead = maker === LEAD_MM_WALLET;
                  if (isBundler || isLead) {
                    for (const pos of openMatching) {
                      if (!pos.shakeoutWatchStartMs) continue;
                      if (isBundler) {
                        pos.shakeoutBundlerNetSol = (pos.shakeoutBundlerNetSol || 0) + (ev === 'buy' ? solAmt : -solAmt);
                      }
                      if (isLead && ev === 'sell') {
                        pos.shakeoutLeadSoldSol = (pos.shakeoutLeadSoldSol || 0) + solAmt;
                      }
                    }
                  }
                }
              }
            }

            // 2b. Zero-Lag Dump Protector untuk posisi yang sudah terbuka (hindari cut pada ping-pong bundler receh)
            if (ev === 'sell') {
              const makerTags: string[] = [];
              if (Array.isArray(act.tts)) act.tts.forEach((t: any) => makerTags.push(String(t).toLowerCase()));
              if (Array.isArray(act.t)) act.t.forEach((t: any) => makerTags.push(String(t).toLowerCase()));
              const isDevCreator = makerTags.some((t) => t === 'dev' || t === 'creator');
              const isBundlerTag = makerTags.some((t) => t === 'bundler');
              if (isDevCreator || isBundlerTag) {
                const usd = Number(act.au || act.u || 0);
                const price = Number(act.p || 0);
                if (mint && (isDevCreator || usd >= Number(this.adaptivePolicy.zeroLagMinBundlerDumpUsd ?? 1000))) {
                  this.pumpSwapPaper?.emergency(mint, 'ZERO_LAG_DEV_DUMP');
                }
                const minBundlerUsdForLane = (laneId: string): number => {
                  if (laneId === 'lane3') return 50;
                  if (laneId === 'lane5') return Number(this.adaptivePolicy.zeroLagMinBundlerDumpUsd ?? 1000);
                  return 500; // Lane 1/2/4: abaikan ping-pong $26-$499, cut hanya dump besar >=$500 (~7 SOL)
                };
                for (const [laneId, lane] of Object.entries(this.lanes)) {
                  if (lane.openPosition && lane.openPosition.mint === act.a && !this.closingLanes.has(laneId)) {
                    const reqUsd = minBundlerUsdForLane(laneId);
                    if (isDevCreator || usd >= reqUsd) {
                      this.logActivity(`🚨 [ZERO-LAG DUMP PROTECTOR] ${lane.name} mendeteksi SELL dari ${makerTags.join('/')} ($${usd.toFixed(0)})! Emergency Cut INSTAN!`, laneId);
                      void this.closeLanePosition(laneId, 'ZERO_LAG_DEV_DUMP', price > 0 ? price : undefined);
                    }
                  }
                }
                for (const dPos of [...this.detachedPositions]) {
                  const dKey = `${dPos.laneId}:${dPos.mint}`;
                  if (dPos.mint === act.a && !this.closingDetachedKeys.has(dKey)) {
                    const reqUsd = minBundlerUsdForLane(dPos.laneId);
                    if (isDevCreator || usd >= reqUsd) {
                      this.logActivity(`🚨 [ZERO-LAG DUMP PROTECTOR] ${dPos.symbol} (${dPos.laneId} BG) mendeteksi SELL dari ${makerTags.join('/')} ($${usd.toFixed(0)})! Emergency Cut INSTAN!`, dPos.laneId);
                      void this.closeDetachedPosition(dPos, 'ZERO_LAG_DEV_DUMP', price > 0 ? price : undefined);
                    }
                  }
                }
              }
            }
          }
        }

        // 3. Sub-second price ticks dari GMGN WebSocket (Persis seperti add-fol / golden)
        if (msg.channel === 'token_stat' && Array.isArray(msg.data)) {
          for (const stat of msg.data) {
            if (stat.a && stat.p) {
              const p = Number(stat.p);
              this.handlePriceTick(stat.a, p);
              const shadow = this.shadowRejectedWatches.get(stat.a);
              if (shadow && p > 0) {
                this.recordShadowPriceTick(shadow, p);
              }
            }
          }
        }
      } catch {}
    });
  }

  private recordBundlerRace(wallet: MonitoredSyndicateWallet, sig: string): void {
    const now = Date.now();
    // Wave baru jika belum ada wave atau wave sebelumnya idle > 8000ms
    if (!this.currentRaceWave || (now - this.currentRaceWave.lastEventTime > 8000)) {
      this.currentRaceWave = {
        waveId: `wave_${now}`,
        startTime: now,
        lastEventTime: now,
        entrants: [],
        seenWallets: [],
      };
    }

    const wave = this.currentRaceWave;
    wave.lastEventTime = now;

    if (wave.seenWallets.includes(wallet.addr)) {
      return; // Sudah tercatat di wave ini
    }
    wave.seenWallets.push(wallet.addr);

    const offsetMs = now - wave.startTime;
    const rank = wave.entrants.length + 1;
    const entrant: RaceEntrant = {
      wallet: wallet.addr,
      label: wallet.label,
      role: wallet.role,
      sig,
      timestamp: now,
      offsetMs,
      rank,
    };
    wave.entrants.push(entrant);

    const medal = rank === 1
      ? '🥇 #1 MASUK PERTAMA'
      : rank === 2
      ? `🥈 #2 MENYUSUL (+${offsetMs}ms)`
      : rank === 3
      ? `🥉 #3 MENYUSUL (+${offsetMs}ms)`
      : `🏃 #${rank} MENYUSUL (+${offsetMs}ms)`;

    this.logActivity(`🏁 [BUNDLER RACE TRACKER] ${medal}: ${entrant.label} (${entrant.wallet.slice(0, 8)}...) | Sig: ${sig.slice(0, 16)}...`);
    this.persistMultiLaneState();
  }

  private persistShadowState(force: boolean = false): void {
    if (!force && Date.now() - this.lastShadowCheckpointAt < SHADOW_AMM_POLL_MS) return;
    try {
      saveShadowCheckpoint(this.dataDir, this.shadowRejectedWatches, this.shadowActorEntries);
      this.lastShadowCheckpointAt = Date.now();
    } catch (err: any) { this.logActivity(`⚠️ [SHADOW CHECKPOINT ERROR] ${err?.message}`); }
  }

  private restoreShadowWatches(): void {
    const checkpoint = loadShadowCheckpoint(this.dataDir);
    for (const event of checkpoint.actorEntries || []) {
      if (event.wallet) this.shadowActorEntries.set(event.wallet, event);
    }
    for (const saved of checkpoint.watches || []) {
      if (!saved.mint || saved.removed) continue;
      this.startShadowRejectedWatch({ ...saved, restored: saved });
    }
    this.persistShadowState(true);
    this.persistMultiLaneState();
    this.logActivity(`👁️ [SHADOW RESTORED] ${this.shadowRejectedWatches.size} token dipulihkan dari checkpoint.`);
  }

  private observeShadowWalletEntry(input: { mint: string; maker: string; action: string; timestamp: any; signature?: string; source: string }): void {
    if (typeof input.mint !== 'string' || typeof input.maker !== 'string' || !input.mint || !input.maker ||
      !['BUY', 'ADD', 'CREATE'].includes(input.action) || !Number.isFinite(Number(input.timestamp)) || Number(input.timestamp) <= 0) return;
    if (!this.shadowActorCache.size || Date.now() - this.shadowActorCacheAt > 30_000) {
      this.shadowActorCache = new Map(getDynamicMonitoredWallets().map(w => [w.addr, w]));
      this.shadowActorCacheAt = Date.now();
    }
    const actor = this.shadowActorCache.get(input.maker) ||
      (input.maker === this.settings.targetDevWallet ? { addr: input.maker, role: 'DEV' } :
        input.maker === this.settings.targetMmWallet ? { addr: input.maker, role: 'LEAD_MM' } : null);
    if (!actor || !['DEV', 'LEAD_MM'].includes(actor.role)) return;
    if ('pumpSwapBuyOnly' in actor && actor.pumpSwapBuyOnly && input.source !== 'SOLANA_RPC') return;
    const eventAtMs = Number(input.timestamp) < 1e12 ? Number(input.timestamp) * 1000 : Number(input.timestamp);
    const event = { mint: input.mint, wallet: input.maker, role: actor.role, action: input.action,
      eventAtMs, observedAtMs: Date.now(), signature: input.signature, source: input.source };
    const previous = this.shadowActorEntries.get(input.maker);
    if (previous && previous.eventAtMs > eventAtMs) return;
    if (eventAtMs > Date.now() + 30_000) return;
    this.shadowActorEntries.set(input.maker, event);
    for (const watch of [...this.shadowRejectedWatches.values()]) {
      if (shadowRotationMatches(watch, event)) {
        watch.endContext = event;
        this.finalizeShadowRejectedWatch(watch.mint, actor.role === 'DEV' ? 'DEV_NEW_TOKEN' : 'LEAD_NEW_TOKEN');
      }
    }
    this.persistShadowState();
  }

  private async observeOnchainShadowEntry(sig: string, actor: MonitoredSyndicateWallet): Promise<void> {
    const info = await this.extractTxLaunchInfo(sig, actor);
    if (info?.shadowEntry) this.observeShadowWalletEntry({ ...info.shadowEntry,
      maker: actor.addr, timestamp: info.shadowEntry.eventAtMs, signature: sig, source: 'SOLANA_RPC' });
  }

  private finalizeAllShadowWatchesOnNewToken(newMint: string): void {
    // The old queue cap remains only for rejected-entry research. Post-exit
    // monitoring ends on a verified actor rotation or dead pool, never queue size.
    const keys = [...this.shadowRejectedWatches.values()].filter(w => w.mint !== newMint && w.rejectReason !== POST_EXIT_SHADOW).map(w => w.mint);
    while (keys.length >= 4) {
      const oldest = keys.shift();
      if (oldest) this.finalizeShadowRejectedWatch(oldest, 'SHADOW_QUEUE_LIMIT');
    }
  }

  private startShadowRejectedWatch(params: {
    mint: string;
    symbol: string;
    poolCreatedAtMs: number;
    rejectReason: string;
    initLpPct: number;
    tracker?: WsPoolTracker;
    firstPriceUsdRef?: number;
    originEntryAtMs?: number;
    restored?: any;
    reentry?: ReturnType<typeof createReentryCandidate>;
  }): void {
    const { mint, symbol, poolCreatedAtMs, rejectReason, initLpPct, tracker, firstPriceUsdRef } = params;
    if (this.shadowRejectedWatches.has(mint)) return;
    this.finalizeAllShadowWatchesOnNewToken(mint);

    const rejectedAtMs = params.restored?.rejectedAtMs || Date.now();
    const postExit = rejectReason === POST_EXIT_SHADOW;
    const alreadyRemoved = !postExit && Boolean(tracker?.removed);
    // Only rejected-entry watches retain the old ten-minute research limit.
    const timer = postExit ? null : setTimeout(() => {
      this.finalizeShadowRejectedWatch(mint, 'MAX_WATCH_10M');
    }, Math.max(0, 10 * 60 * 1000 - (Date.now() - rejectedAtMs)));

    const watch: ShadowRejectedWatch = {
      mint,
      symbol,
      poolCreatedAtMs,
      rejectedAtMs,
      rejectReason,
      initLpPct,
      minLpPct: tracker ? tracker.currentLpPct : initLpPct,
      currentLpPct: tracker ? tracker.currentLpPct : initLpPct,
      buyCount: tracker ? tracker.buyCount : 0,
      sellCount: tracker ? tracker.sellCount : 0,
      addBuySol: tracker ? tracker.addBuySol : 0,
      addSellSol: tracker ? tracker.addSellSol : 0,
      uniqueBuyers: new Set<string>(tracker ? tracker.uniqueBuyers : []),
      syndicateBundlers: new Set<string>(tracker ? tracker.syndicateBundlers : []),
      seenHashes: new Set<string>(tracker ? tracker.seenHashes : []),
      firstPriceUsd: firstPriceUsdRef && firstPriceUsdRef > 0 ? firstPriceUsdRef : null,
      peakPriceUsd: firstPriceUsdRef && firstPriceUsdRef > 0 ? firstPriceUsdRef : 0,
      lastPriceUsd: firstPriceUsdRef && firstPriceUsdRef > 0 ? firstPriceUsdRef : null,
      lastSnapSec: -2,
      priceSnapshots: [],
      firstAmmPriceUsd: firstPriceUsdRef && firstPriceUsdRef > 0 ? firstPriceUsdRef : null,
      peakAmmPriceUsd: firstPriceUsdRef && firstPriceUsdRef > 0 ? firstPriceUsdRef : 0,
      ammSnapshots: [],
      ammPoller: null,
      ammInFlight: false,
      ammNoRouteCount: 0,
      removed: alreadyRemoved,
      removedAtSec: alreadyRemoved ? Math.max(0, Math.round((rejectedAtMs - poolCreatedAtMs) / 1000)) : null,
      timer,
      originEntryAtMs: params.originEntryAtMs,
      wsSampleCount: 0, ammSampleCount: 0, lastAmmAtMs: null,
      lpRemovalObserved: Boolean(tracker?.removed),
      ...(params.reentry ? { reentry: params.reentry } : {}),
    };
    if (params.restored) {
      Object.assign(watch, params.restored, { timer, ammPoller: null, ammInFlight: false,
        uniqueBuyers: new Set<string>(params.restored.uniqueBuyers || []),
        syndicateBundlers: new Set<string>(params.restored.syndicateBundlers || []),
        seenHashes: new Set<string>(params.restored.seenHashes || []) });
    }

    this.shadowRejectedWatches.set(mint, watch);
    for (const event of this.shadowActorEntries.values()) {
      if (shadowRotationMatches(watch, event)) {
        watch.endContext = event;
        this.finalizeShadowRejectedWatch(mint, event.role === 'DEV' ? 'DEV_NEW_TOKEN' : 'LEAD_NEW_TOKEN');
        return;
      }
    }
    if (alreadyRemoved) {
      this.finalizeShadowRejectedWatch(mint, 'REMOVED_DURING_GATE');
      return;
    }

    const pollShadowAmm = async () => {
      if (this.shadowRejectedWatches.get(mint) !== watch) return;
      if (watch.ammInFlight || !this.page || this.page.isClosed()) return;
      // Prioritas penuh untuk posisi live: skip poll shadow saat ada lane aktif
      const hasActiveLive = Object.values(this.lanes).some((l) => Boolean(l.openPosition)) || this.detachedPositions.length > 0;
      if (hasActiveLive) return;

      watch.ammInFlight = true;
      try {
        const wallet = this.currentWallet || DEFAULT_SWAP_WALLET;
        const stakeUsd = this.settings.stakeUsd || 0.25;
        const solUsd = this.solPriceUsd > 0 ? this.solPriceUsd : 70;
        const route = await getBrowserBuySwapRoute(
          this.page,
          mint,
          wallet,
          stakeUsd,
          solUsd,
          this.settings.buySlippagePercent,
          1
        );
        if (this.shadowRejectedWatches.get(mint) !== watch) return;
        watch.lastAmmAtMs = Date.now();
        const sec = Math.max(0, Math.floor((Date.now() - watch.poolCreatedAtMs) / 1000));

        if (route.ok && route.impliedPriceUsd && route.impliedPriceUsd > 0) {
          watch.ammNoRouteCount = 0;
          const p = route.impliedPriceUsd;
          if (watch.firstAmmPriceUsd === null) watch.firstAmmPriceUsd = p;
          if (p > watch.peakAmmPriceUsd) watch.peakAmmPriceUsd = p;
          const pnlPct = watch.firstAmmPriceUsd > 0 ? Number((((p - watch.firstAmmPriceUsd) / watch.firstAmmPriceUsd) * 100).toFixed(2)) : 0;
          const snapshot = { sec, priceUsd: p, pnlPct };
          appendShadowPrice(this.dataDir, watch, 'AMM', snapshot);
          watch.ammSampleCount++;
          watch.ammSnapshots.push(snapshot);
          if (watch.ammSnapshots.length > 150) watch.ammSnapshots.shift();
          if (watch.firstPriceUsd === null) this.recordShadowPriceTick(watch, p);
          void this.maybeReenterFromShadow(watch, p);
        } else {
          const errStr = (route.error || '').toLowerCase();
          const isNoLiq =
            errStr.includes('no route') ||
            errStr.includes('little pool hit') ||
            errStr.includes('zero liquidity') ||
            errStr.includes('no external pool') ||
            errStr.includes('insufficient liquidity') ||
            errStr.includes('empty');
          if (isNoLiq) {
            watch.ammNoRouteCount++;
            const snapshot = { sec, priceUsd: 0, pnlPct: -100, error: errStr.slice(0, 60) };
            appendShadowPrice(this.dataDir, watch, 'AMM', snapshot);
            watch.ammSampleCount++;
            watch.ammSnapshots.push(snapshot);
            if (watch.ammSnapshots.length > 150) watch.ammSnapshots.shift();
            if (watch.ammNoRouteCount >= 2) {
              watch.removed = true;
              watch.removedAtSec = sec;
              this.finalizeShadowRejectedWatch(mint, 'AMM_NO_ROUTE_2X');
              return;
            }
          }
        }
      } catch {} finally {
        watch.ammInFlight = false;
        this.persistShadowState();
        this.persistMultiLaneState();
      }
    };

    watch.ammPoller = setInterval(() => {
      void this.ensureTokenSubscribed(mint);
      void pollShadowAmm();
      this.persistShadowState();
    }, SHADOW_AMM_POLL_MS);
    void pollShadowAmm();

    this.persistShadowState(true);
    this.persistMultiLaneState();
    this.logActivity(`👁️ [SHADOW WATCH] ${symbol} (${mint.slice(0, 8)}...) | ${rejectReason} | WS berlanjut · AMM tiap ${SHADOW_AMM_POLL_MS / 1000}s | ${postExit ? 'sampai pool mati / Dev atau Lead masuk token lain' : 'riset penolakan maks 10m'}.`);
    void this.ensureTokenSubscribed(mint);
  }

  private recordShadowPriceTick(watch: ShadowRejectedWatch, priceUsd: number): void {
    if (!Number.isFinite(priceUsd) || priceUsd <= 0) return;
    if (watch.firstPriceUsd === null) watch.firstPriceUsd = priceUsd;
    if (priceUsd > watch.peakPriceUsd) watch.peakPriceUsd = priceUsd;
    watch.lastPriceUsd = priceUsd;
    void this.maybeReenterFromShadow(watch, priceUsd);

    const sec = Math.max(0, Math.floor((Date.now() - watch.poolCreatedAtMs) / 1000));
    if (sec - watch.lastSnapSec >= 2) {
      watch.lastSnapSec = sec;
      const pnlPct = watch.firstPriceUsd > 0 ? ((priceUsd - watch.firstPriceUsd) / watch.firstPriceUsd) * 100 : 0;
      const snapshot = { sec, priceUsd, pnlPct: Number(pnlPct.toFixed(2)) };
      appendShadowPrice(this.dataDir, watch, 'WS', snapshot);
      watch.wsSampleCount++;
      watch.priceSnapshots.push(snapshot);
      if (watch.priceSnapshots.length > 300) watch.priceSnapshots.shift();
      this.persistShadowState();
    }
  }

  private reentryWaitBlockReason(attempt: ReentryAttempt, priceUsd = attempt.watch.reentryPriceUsd): string | undefined {
    const { watch, candidate } = attempt;
    if (!this.isRunning || !this.settings.enabled) return 'RUNNER_STOPPED_OR_DISABLED';
    if (!this.page || this.page.isClosed()) return 'BROWSER_UNAVAILABLE';
    if (this.shadowRejectedWatches.get(watch.mint) !== watch || watch.reentry !== candidate) return 'REENTRY_SHADOW_ENDED';
    if (!this.isLane5Eligible(candidate.poolMode, false)) return 'POLICY_NO_LONGER_ELIGIBLE';
    if (this.lanes.lane5.openPosition?.isRealBuy || this.closingLanes.has('lane5') ||
        this.closingDetachedKeys.has(`lane5:${watch.mint}`)) return 'LANE_REAL_OR_EXIT_BUSY';
    const pendingRug = this.guardStore.config.enabled && this.guardStore.state.pendingPostRug;
    const reason = reentryBlockReason({ candidate, state: this.reentryHistory.get(watch.mint),
      nowMs: Date.now(), priceUsd, watch, hasOpenPosition: this.isMintCurrentlyOpen(watch.mint),
      pauseEntries: this.adaptivePolicy.pauseEntries,
      postRugUntilMs: pendingRug ? pendingRug.exitTime + this.guardStore.config.postRugSeconds * 1000 : 0 });
    if (reason) return reason;
    // Continuation may use its own entry cap, independent of the new-pool WS gate.
    const factoryConfig = readFactoryGuardConfig(this.dataDir);
    const creator = creatorForMint(this.dataDir, watch.mint,
      attempt.tracker?.creatorId || this.gmgnCreators.get(watch.mint) || candidate.creatorId);
    const allowance = candidate.config.maxPoolAgeSeconds ?? this.adaptivePolicy.maxPoolAgeSeconds;
    const maxPoolAgeSeconds = isFactoryCreator(factoryConfig, creator.creatorId)
      ? Math.min(allowance, factoryConfig.reentryPoolAgeCapSeconds) : allowance;
    if (Date.now() - watch.poolCreatedAtMs >= maxPoolAgeSeconds * 1000) return 'ADAPTIVE_POOL_AGE_CAP';
  }

  private async maybeReenterFromShadow(watch: ShadowRejectedWatch, priceUsd: number): Promise<void> {
    const candidate = watch.reentry;
    if (watch.rejectReason !== POST_EXIT_SHADOW || !candidate) return;
    watch.reentryPriceUsd = priceUsd;
    if (this.pendingAdaptiveEntries.has(watch.mint)) return;
    const tracker: WsPoolTracker = {
      ...watch, creatorId: candidate.creatorId, initPostLeadMm: false, leadMmBuySol: 0,
      pumpSwapPoolAddress: candidate.poolAddress,
      devHoldingBand: candidate.devHoldingBand ? { ...candidate.devHoldingBand } : undefined,
      devHoldingBandConfig: candidate.devHoldingBand,
    };
    const attempt = { watch, candidate, tracker };
    if (this.reentryWaitBlockReason(attempt)) return;
    const entryClass = `REENTRY_${candidate.number}`;
    const audit: AdaptiveEntryWaitAudit = { id: `${watch.mint}:${entryClass}:${Date.now()}`,
      mint: watch.mint, symbol: watch.symbol, entryClass, rulesPassedAtMs: Date.now(),
      delayMs: ADAPTIVE_ENTRY_WAIT_MS, routeAuditVersion: 1, d1Enabled: false };
    this.pendingAdaptiveEntries.set(watch.mint, audit);
    this.logActivity(`🔁 [${entryClass}] ${watch.symbol} naik dari exit; cek ulang setelah 10s.`, 'lane5');
    try {
      await runAdaptiveEntryWait({ audit,
        check: () => this.reentryWaitBlockReason(attempt),
        record: (event: AdaptiveEntryWaitAudit) => this.recordAdaptiveEntryWait(event),
        revalidate: async () => {
          const security = await this.checkTokenSecurityOnce(watch.mint, tracker);
          return security.safe ? undefined : security.reason || 'SECURITY_RECHECK_FAILED';
        },
        enter: async (_wait: AdaptiveEntryWaitAudit, emit: (phase: string, reason?: string) => void) => {
          await this.executeQuotedEntry(watch.mint, watch.symbol, 0, 0, entryClass,
            candidate.tokenName, watch.poolCreatedAtMs, candidate.poolMode, ['lane5'], audit, emit,
            candidate.allowRealOrder, attempt);
          return audit.enteredAtMs !== undefined;
        },
      });
    } finally {
      this.pendingAdaptiveEntries.delete(watch.mint);
      this.persistShadowState(true);
      this.persistMultiLaneState();
    }
  }

  private finalizeShadowRejectedWatch(mint: string, endReason: string = 'LP_REMOVED'): void {
    const watch = this.shadowRejectedWatches.get(mint);
    if (!watch) return;
    if (watch.timer) clearTimeout(watch.timer);
    if (watch.ammPoller) clearInterval(watch.ammPoller);
    this.shadowRejectedWatches.delete(mint);

    const now = Date.now();
    const watchDurationSec = Math.max(0, Math.round((now - watch.rejectedAtMs) / 1000));
    const peakGainPct =
      watch.firstPriceUsd && watch.firstPriceUsd > 0
        ? Number((((watch.peakPriceUsd - watch.firstPriceUsd) / watch.firstPriceUsd) * 100).toFixed(2))
        : 0;
    const peakAmmGainPct =
      watch.firstAmmPriceUsd && watch.firstAmmPriceUsd > 0
        ? Number((((watch.peakAmmPriceUsd - watch.firstAmmPriceUsd) / watch.firstAmmPriceUsd) * 100).toFixed(2))
        : 0;
    const netAddedSol = Number((watch.addBuySol - watch.addSellSol).toFixed(2));

    const record = {
      mint: watch.mint,
      symbol: watch.symbol,
      poolCreatedAtMs: watch.poolCreatedAtMs,
      rejectedAtMs: watch.rejectedAtMs,
      finalizedAtMs: now,
      watchDurationSec,
      endReason,
      rejectReason: watch.rejectReason,
      initLpPct: Number(watch.initLpPct.toFixed(2)),
      minLpPct: Number(watch.minLpPct.toFixed(2)),
      finalLpPct: Number(watch.currentLpPct.toFixed(2)),
      uniqueBuyers: watch.uniqueBuyers.size,
      syndicateBundlers: watch.syndicateBundlers.size,
      buyCount: watch.buyCount,
      sellCount: watch.sellCount,
      addBuySol: Number(watch.addBuySol.toFixed(2)),
      addSellSol: Number(watch.addSellSol.toFixed(2)),
      netAddedSol,
      firstPriceUsd: watch.firstPriceUsd,
      peakPriceUsd: watch.peakPriceUsd,
      lastPriceUsd: watch.lastPriceUsd,
      peakGainPct,
      firstAmmPriceUsd: watch.firstAmmPriceUsd,
      peakAmmPriceUsd: watch.peakAmmPriceUsd,
      peakAmmGainPct,
      removed: watch.removed,
      removedAtSec: watch.removedAtSec,
      ...shadowPriceHistory(this.dataDir, watch),
      originEntryAtMs: watch.originEntryAtMs,
      routePollSeconds: SHADOW_AMM_POLL_MS / 1000,
      lpRemovalObserved: watch.lpRemovalObserved,
      endContext: watch.endContext,
    };

    try {
      appendFileSync(join(this.dataDir, 'rejected-watches.jsonl'), JSON.stringify(record) + '\n', 'utf8');
    } catch {}

    this.persistShadowState(true);
    this.persistMultiLaneState();
    this.logActivity(
      `👁️ [SHADOW WATCH SAVED] ${watch.symbol} (${watch.mint.slice(0, 8)}...) | End: ${endReason} (${watchDurationSec}s) | uniqB=${watch.uniqueBuyers.size} | synBund=${watch.syndicateBundlers.size} | addBuy=${watch.addBuySol.toFixed(1)} SOL | PeakWS: ${peakGainPct >= 0 ? '+' : ''}${peakGainPct.toFixed(1)}% | PeakAMM: ${peakAmmGainPct >= 0 ? '+' : ''}${peakAmmGainPct.toFixed(1)}% (${watch.ammSampleCount}q) | removed=${watch.removed}`
    );
    if (watch.rejectReason === 'POST_EXIT_SHADOW') {
      this.triggerAutoPromoteAsync(`POST_SHADOW:${watch.symbol}`);
    }
  }

  private async extractTxLaunchInfo(sig: string, entryWallet?: MonitoredSyndicateWallet): Promise<{ mint: string; blockTimeMs: number; initLpPct: number; initPostLeadMm: boolean; isRemoveAll: boolean; solExtracted: number; isPumpSwap: boolean; pumpSwapPoolAddress?: string; shadowEntry?: any } | null> {
    const rpcUrl = getSolanaRpcUrl();
    const POOL_AUTH = 'HLnpSz9h2S4hiLQ43rnSD9XkcUThA7B8hQMKmDaiTLcC';
    const PUMPSWAP_PROGRAM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await fetch(rpcUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'getTransaction',
            params: [sig, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]
          })
        });
        const data = await res.json();
        const result = data?.result;
        const balances = result?.meta?.postTokenBalances || [];
        const preBalancesSol = result?.meta?.preBalances || [];
        const postBalancesSol = result?.meta?.postBalances || [];
        let mint: string | null = null;
        for (const b of balances) {
          if (b.mint && b.mint !== 'So11111111111111111111111111111111111111112') {
            mint = b.mint;
            break;
          }
        }
        if (!mint) {
          const preToks = result?.meta?.preTokenBalances || [];
          for (const b of preToks) {
            if (b.mint && b.mint !== 'So11111111111111111111111111111111111111112') {
              mint = b.mint;
              break;
            }
          }
        }
        const shadowEntry = entryWallet ? shadowEntryFromTransaction(result, entryWallet, mint) : null;
        if (entryWallet?.pumpSwapBuyOnly) {
          if (result && !shadowEntry) return null;
          if (shadowEntry) mint = shadowEntry.mint;
        }
        if (mint) {
          const logs: string[] = result?.meta?.logMessages || [];
          const isPumpSwap = logs.some((l) => l.includes(PUMPSWAP_PROGRAM));
          let lpTok = 0;
          let pumpSwapPoolAddress = entryWallet?.pumpSwapBuyOnly ? shadowEntry?.pool : undefined;
          const verifiedPool = pumpSwapPoolAddress;
          for (const b of balances) {
            if (b.mint === mint && b.owner === (verifiedPool || POOL_AUTH)) {
              lpTok += Number(b.uiTokenAmount?.uiAmount || 0);
            }
          }
          if (!verifiedPool && lpTok === 0 && isPumpSwap) {
            const wsolPoolOwners = new Set<string>();
            for (const b of balances) {
              if (b.mint === 'So11111111111111111111111111111111111111112' && b.owner && Number(b.uiTokenAmount?.uiAmount || 0) >= 1) {
                wsolPoolOwners.add(b.owner);
              }
            }
            for (const b of balances) {
              if (b.mint === mint && b.owner && wsolPoolOwners.has(b.owner)) {
                lpTok += Number(b.uiTokenAmount?.uiAmount || 0);
                if (!pumpSwapPoolAddress) pumpSwapPoolAddress = b.owner;
              }
            }
          }
          // Jika lpTok < 10M (< 1% supply), POOL_AUTH (HLnpSz) kemungkinan decoy pool tipis!
          // Periksa vault pool utama (Meteora VirtualPool / PumpSwap / AMM lain) di akun non-feePayer:
          if (!verifiedPool && lpTok < 10_000_000) {
            const feePayer = String(result?.transaction?.message?.accountKeys?.[0]?.pubkey || result?.transaction?.message?.accountKeys?.[0] || '');
            let maxVaultTok = 0;
            let maxVaultAddress: string | undefined;
            for (const b of balances) {
              if (b.mint === mint && b.owner && b.owner !== feePayer && b.owner !== POOL_AUTH) {
                const amt = Number(b.uiTokenAmount?.uiAmount || 0);
                if (amt > maxVaultTok) {
                  maxVaultTok = amt;
                  maxVaultAddress = b.owner;
                }
              }
            }
            if (maxVaultTok >= 10_000_000) {
              lpTok = maxVaultTok;
              if (!pumpSwapPoolAddress) pumpSwapPoolAddress = maxVaultAddress;
            }
          }
          const initLpPct = verifiedPool || lpTok >= 10_000_000 ? Math.min(100, (lpTok / 1_000_000_000) * 100) : 100;
          const blockTimeMs = result?.blockTime ? Number(result.blockTime) * 1000 : Date.now();
          const initPostLeadMm = !logs.some((l) => l.includes('InitializeCustomizablePool') || l.includes('InitializePool'));
          const isRemoveAll = logs.some((l) => l.includes('RemoveAllLiquidity'));
          const feePayerSolDelta = (preBalancesSol.length && postBalancesSol.length)
            ? (Number(postBalancesSol[0]) - Number(preBalancesSol[0])) / 1e9
            : 0;
          const solExtracted = Math.max(0, Number(feePayerSolDelta.toFixed(4)));
          return { mint, blockTimeMs, initLpPct, initPostLeadMm, isRemoveAll, solExtracted, isPumpSwap, pumpSwapPoolAddress,
            shadowEntry };
        }
        if (attempt < 3) await new Promise((r) => setTimeout(r, 200));
      } catch {
        if (attempt < 3) await new Promise((r) => setTimeout(r, 200));
      }
    }
    return null;
  }

  private async resolvePoolMetadata(mint: string): Promise<{ symbol: string; name: string; pairCreatedAtMs: number | null }> {
    try {
      const [metadata, dexRes] = await Promise.all([
        this.metadataStore.resolve(this.page, mint),
        fetch(`https://api.dexscreener.com/latest/dex/tokens/${mint}`, { signal: AbortSignal.timeout(2500) }).then(r => r.json()).catch(() => null),
      ]);
      const pairs: any[] = Array.isArray(dexRes?.pairs) ? dexRes.pairs : [];
      const firstPair = pairs[0];
      const createdTimes = pairs
        .map((p) => (p?.pairCreatedAt ? Number(p.pairCreatedAt) : 0))
        .filter((t) => Number.isFinite(t) && t > 0);
      return {
        symbol: symbolKey(metadata?.symbol) ? metadata.symbol : firstPair?.baseToken?.symbol || 'SYNDICATE',
        name: symbolKey(metadata?.symbol) ? metadata.name : firstPair?.baseToken?.name || 'Syndicate Token',
        pairCreatedAtMs: createdTimes.length > 0 ? Math.min(...createdTimes) : null,
      };
    } catch {
      return { symbol: 'SYNDICATE', name: 'Syndicate Token', pairCreatedAtMs: null };
    }
  }

  /**
   * Cari timestamp genesis on-chain paling awal dari mint (maks 2 panggilan RPC ringan),
   * agar ketika Dexscreener belum ter-index, tx swap susulan (seperti kasus 7ewWriQ1 t+28s)
   * tidak pernah menyamar menjadi umur pool 0.9s.
   */
  private async fetchOnchainMintBirthMs(mint: string, maxDelaySec: number): Promise<{ birthMs: number | null; definiteTooOld: boolean }> {
    const endpoints = ['https://solana-rpc.publicnode.com', getSolanaRpcUrl()];
    const fetchSigs = async (before?: string) => {
      const params: any[] = [mint, before ? { limit: 100, before } : { limit: 100 }];
      for (const rpc of endpoints) {
        try {
          const res = await fetch(rpc, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSignaturesForAddress', params }),
            signal: AbortSignal.timeout(2000),
          });
          if (!res.ok) continue;
          const data = await res.json();
          if (Array.isArray(data?.result)) return data.result as Array<{ signature: string; blockTime?: number | null }>;
        } catch {}
      }
      return null;
    };

    try {
      const page1 = await fetchSigs();
      if (!page1 || page1.length === 0) return { birthMs: null, definiteTooOld: false };

      const oldest1 = page1[page1.length - 1];
      const oldest1Ms = oldest1?.blockTime ? Number(oldest1.blockTime) * 1000 : null;
      if (page1.length < 100) {
        return {
          birthMs: oldest1Ms,
          definiteTooOld: oldest1Ms ? (Date.now() - oldest1Ms) / 1000 > maxDelaySec : false,
        };
      }

      if (oldest1Ms && (Date.now() - oldest1Ms) / 1000 > maxDelaySec) {
        return { birthMs: oldest1Ms, definiteTooOld: true };
      }

      const page2 = await fetchSigs(oldest1.signature);
      if (!page2 || page2.length === 0) {
        return { birthMs: oldest1Ms, definiteTooOld: false };
      }
      const oldest2 = page2[page2.length - 1];
      const oldest2Ms = oldest2?.blockTime ? Number(oldest2.blockTime) * 1000 : oldest1Ms;
      const reachedTooOld = oldest2Ms ? (Date.now() - oldest2Ms) / 1000 > maxDelaySec : false;
      return { birthMs: oldest2Ms, definiteTooOld: reachedTooOld };
    } catch {
      return { birthMs: null, definiteTooOld: false };
    }
  }

  private async resolveTruePoolOrigin(
    mint: string,
    fallbackTxMs: number,
    maxDelaySec: number
  ): Promise<{ meta: { symbol: string; name: string; pairCreatedAtMs: number | null }; poolCreatedAtMs: number; poolAgeSec: number; definiteTooOld: boolean }> {
    const [meta, onchain] = await Promise.all([
      this.resolvePoolMetadata(mint),
      this.fetchOnchainMintBirthMs(mint, maxDelaySec),
    ]);
    const candidates = [fallbackTxMs];
    if (meta.pairCreatedAtMs) candidates.push(meta.pairCreatedAtMs);
    if (onchain.birthMs) candidates.push(onchain.birthMs);
    const poolCreatedAtMs = Math.min(...candidates);
    const poolAgeSec = Math.max(0, (Date.now() - poolCreatedAtMs) / 1000);
    return { meta, poolCreatedAtMs, poolAgeSec, definiteTooOld: onchain.definiteTooOld || poolAgeSec > maxDelaySec };
  }

  private isMintCurrentlyOpen(mint: string): boolean {
    return (
      Object.values(this.lanes).some((l) => l.openPosition?.mint === mint) ||
      this.detachedPositions.some((d) => d.mint === mint)
    );
  }

  private cancelShadowWatchWithoutSave(mint: string): void {
    const watch = this.shadowRejectedWatches.get(mint);
    if (!watch) return;
    if (watch.timer) clearTimeout(watch.timer);
    if (watch.ammPoller) clearInterval(watch.ammPoller);
    this.shadowRejectedWatches.delete(mint);
    this.persistShadowState(true);
  }

  private async fetchLivePumpSwapStats(mint: string): Promise<{
    found: boolean;
    live: boolean;
    pairAddress?: string;
    buys5m: number;
    sells5m: number;
    vol5mUsd: number;
    liqUsd: number;
  } | null> {
    try {
      const dexRes = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${mint}`, {
        signal: AbortSignal.timeout(2000),
      }).then((r) => r.json()).catch(() => null);
      const pairs: any[] = Array.isArray(dexRes?.pairs) ? dexRes.pairs : [];
      const ps = pairs.find((p) => String(p?.dexId || '').toLowerCase() === 'pumpswap');
      if (!ps) return { found: false, live: false, buys5m: 0, sells5m: 0, vol5mUsd: 0, liqUsd: 0 };
      const buys5m = Number(ps.txns?.m5?.buys ?? ps.txns?.h1?.buys ?? 0);
      const sells5m = Number(ps.txns?.m5?.sells ?? ps.txns?.h1?.sells ?? 0);
      const vol5mUsd = Number(ps.volume?.m5 ?? ps.volume?.h1 ?? 0);
      const liqUsd = Number(ps.liquidity?.usd ?? 0);
      const live = buys5m >= 25 && vol5mUsd >= 4000 && liqUsd >= 8000 && buys5m >= sells5m * 0.8;
      return {
        found: true,
        live,
        pairAddress: ps.pairAddress || undefined,
        buys5m,
        sells5m,
        vol5mUsd,
        liqUsd,
      };
    } catch {
      return null;
    }
  }

  private async handleOnchainSyndicateTrigger(sig: string, w: MonitoredSyndicateWallet): Promise<void> {
    if (!this.settings.enabled && this.shadowRejectedWatches.size === 0) return;
    const processingKey = w.pumpSwapBuyOnly ? `${w.addr}:${sig}` : sig;
    if (this.processingSigs.has(processingKey)) return;
    this.processingSigs.add(processingKey);

    try {
      // 1. Ekstrak mint + blockTime + saldo awal LP Vault langsung dari tx on-chain
      const txInfo = await this.extractTxLaunchInfo(sig, w);
      if (!w.pumpSwapBuyOnly && txInfo?.shadowEntry) this.observeShadowWalletEntry({ ...txInfo.shadowEntry,
        maker: w.addr, timestamp: txInfo.shadowEntry.eventAtMs, signature: sig, source: 'SOLANA_RPC' });
      if (w.pumpSwapBuyOnly && !txInfo?.shadowEntry) return;
      if (!this.settings.enabled) return;

      // 2. Jika belum ter-parse dari tx, fallback ke GMGN wallet activities
      if (!txInfo) {
        await this.checkDevActivities();
        return;
      }
      const { mint } = txInfo;

      let isPumpSwapRetrigger = false;
      if (this.enteredMints.has(mint)) {
        // 2a. Jika mint sedang menunggu di WS Gate dan baru migrasi ke PumpSwap -> upgrade tracker & paksa re-subscribe WS!
        const activeTracker = this.wsPoolTrackers.get(mint);
        if (activeTracker && txInfo.isPumpSwap) {
          const wasPumpSwap = activeTracker.isPumpSwap;
          activeTracker.isPumpSwap = true;
          if (txInfo.pumpSwapPoolAddress && !activeTracker.pumpSwapPoolAddress) {
            activeTracker.pumpSwapPoolAddress = txInfo.pumpSwapPoolAddress;
          }
          void this.ensureTokenSubscribed(mint, true);
          if (!wasPumpSwap) {
            this.logActivity(`🔄 [PUMPSWAP UPGRADE] ${mint.slice(0, 8)}... pindah ke PumpSwap (pool ${activeTracker.pumpSwapPoolAddress?.slice(0, 8) || 'NEW'}) — re-subscribe WS!`);
          }
          return;
        }

        // 2b. Jika mint dulu dibuat Dev tapi timeout ABORTED_OR_NO_BUNDLER_WAVE lalu Lead MM/Sniper masuk di PumpSwap -> RE-TRIGGER Lane 5!
        const prior = this.retriggerableDevMints.get(mint);
        const shadowActive = this.shadowRejectedWatches.get(mint);
        const withinWindow = prior && (Date.now() - prior.firstDetectedMs) <= 360_000;
        if (
          prior &&
          withinWindow &&
          w.role === 'LEAD_MM' &&
          txInfo.isPumpSwap &&
          !this.actuallyTradedMints.has(mint) &&
          !this.isMintCurrentlyOpen(mint) &&
          !shadowActive?.removed
        ) {
          isPumpSwapRetrigger = true;
          this.retriggerableDevMints.delete(mint);
          this.cancelShadowWatchWithoutSave(mint);
          const ageSinceFirstSec = Math.round((Date.now() - prior.firstDetectedMs) / 1000);
          this.logActivity(`🔥 [PUMPSWAP RE-TRIGGER] ${w.label} masuk ke ${mint.slice(0, 8)}... pasca-migrasi PumpSwap (+${ageSinceFirstSec}s)! Membuka ulang gate Lane 5...`);
        } else {
          return;
        }
      }
      this.enteredMints.add(mint);

      // 3. Penegakan Umur Pool On-Chain:
      // Lane 1–4 ketat pada fixedMaxDelaySec (15s Mode A / 32s Mode B),
      // sedangkan Lane 5 adaptif memperluas pintu depan RPC hingga wsGateMaxPoolAgeSeconds (atau 360s khusus PumpSwap re-trigger Lead MM)!
      const isModeBCandidate = !txInfo.isPumpSwap && txInfo.initLpPct >= 95;
      const limits = this.getEntryGateLimits(isModeBCandidate);
      const fixedMaxDelaySec = limits.fixedMaxDelaySec;
      const effectiveMaxDelaySec = isPumpSwapRetrigger ? Math.max(limits.effectiveMaxDelaySec, 360) : limits.effectiveMaxDelaySec;
      const { meta, poolCreatedAtMs, poolAgeSec, definiteTooOld } = await this.resolveTruePoolOrigin(mint, txInfo.blockTimeMs, effectiveMaxDelaySec);
      if (definiteTooOld || poolAgeSec > effectiveMaxDelaySec) {
        this.logActivity(`⏩ [POOL TOO OLD] ${meta.symbol} (${mint.slice(0, 8)}...) ditolak! Umur pool aslinya sudah ${poolAgeSec.toFixed(1)}s (> batas ${effectiveMaxDelaySec}s).`);
        return;
      }
      const triggerLateForFixed = isPumpSwapRetrigger || poolAgeSec > fixedMaxDelaySec;

      this.logActivity(`🚨 [SOLANA RPC TRIGGER] Mint Terdeteksi: ${mint} (${meta.symbol}${txInfo.isPumpSwap ? ' | PumpSwap' : ''}) dari ${w.label} | Umur Pool: ${poolAgeSec.toFixed(1)}s | Sisa LP Awal: ${txInfo.initLpPct.toFixed(1)}%`);
      if (w.pumpSwapBuyOnly && txInfo.shadowEntry) {
        this.observeShadowWalletEntry({ ...txInfo.shadowEntry,
          maker: w.addr, timestamp: txInfo.shadowEntry.eventAtMs, signature: sig, source: 'SOLANA_RPC' });
      }
      this.finalizeAllShadowWatchesOnNewToken(mint);

      // 3b. Guard Anti-Trap Berbasis Rasio LP <= 55% (khusus Meteora DAMM v2; di PumpSwap graduasi LP wajar ~10%–21% karena ~79% terjual di bonding curve)
      const lowLpThreshold = txInfo.isPumpSwap ? 1.0 : 55.0;
      if (txInfo.initLpPct <= lowLpThreshold) {
        const reason = `LOW_INIT_LP (${txInfo.initLpPct.toFixed(1)}% <= ${lowLpThreshold.toFixed(1)}%)`;
        this.logActivity(`⛔ [LOW INIT LP REJECT] ${meta.symbol} (${mint.slice(0, 8)}...) ditolak! Rasio Sisa LP Awal hanya ${txInfo.initLpPct.toFixed(1)}% (<= ${lowLpThreshold.toFixed(1)}% batas aman rasio LP).`);
        this.startShadowRejectedWatch({ mint, symbol: meta.symbol, poolCreatedAtMs, rejectReason: reason, initLpPct: txInfo.initLpPct });
        return;
      }

      // 4. Subscribe GMGN WebSocket di detik ke-0 SEBELUM entry agar setiap tick terhitung manual secara real-time
      const tracker: WsPoolTracker = {
        mint,
        poolCreatedAtMs,
        initLpPct: txInfo.initLpPct,
        currentLpPct: txInfo.initLpPct,
        initPostLeadMm: txInfo.initPostLeadMm,
        isPumpSwap: txInfo.isPumpSwap,
        pumpSwapPoolAddress: txInfo.pumpSwapPoolAddress,
        leadMmBuySol: 0,
        buyCount: 0,
        sellCount: 0,
        addBuySol: 0,
        addSellSol: 0,
        uniqueBuyers: new Set<string>(),
        syndicateBundlers: new Set<string>(),
        seenHashes: new Set<string>(),
        removed: false,
      };
      this.wsPoolTrackers.set(mint, tracker);
      if (this.settings.dryRun) this.pumpSwapPaper?.track(tracker);
      await this.ensureTokenSubscribed(mint);

      // 5. WebSocket Confirm-Before-Buy Gate + Dev Wallet Security Check
      try {
        const sec = await this.checkTokenSecurity(mint, poolCreatedAtMs, tracker);
        const rulesPassedAtMs = Date.now();
        const poolMode: 'MODE_A' | 'MODE_B' =
          sec.resolvedPoolMode ?? ((!tracker.isPumpSwap && tracker.initLpPct >= 95 && tracker.currentLpPct >= 90 && poolAgeSec >= 15) ? 'MODE_B' : 'MODE_A');

        if (!sec.safe) {
          this.logActivity(`⛔ [PRE-ENTRY SECURITY REJECT] ${meta.symbol} (${mint.slice(0, 8)}...): ${sec.reason}`);
          if (w.role === 'DEV' && sec.reason?.startsWith('ABORTED_OR_NO_BUNDLER_WAVE') && tracker.initLpPct > 55) {
            this.retriggerableDevMints.set(mint, {
              firstDetectedMs: poolCreatedAtMs,
              rejectedAtMs: Date.now(),
              reason: sec.reason,
            });
          } else {
            this.retriggerableDevMints.delete(mint);
          }
          this.startShadowRejectedWatch({ mint, symbol: meta.symbol, poolCreatedAtMs, rejectReason: sec.reason || 'REJECTED', initLpPct: tracker.initLpPct, tracker });
          if (sec.staleDevOnly) {
            const staleTargets = this.resolveTargetLanes(poolMode, true, Boolean(sec.lateGateOnly) || triggerLateForFixed);
            if (staleTargets.length > 0) {
              let resolvedSymbol = meta.symbol;
              let resolvedName = meta.name;
              if (resolvedSymbol === 'SYNDICATE') {
                const freshMeta = await this.resolvePoolMetadata(mint);
                resolvedSymbol = freshMeta.symbol;
                resolvedName = freshMeta.name;
              }
              this.logActivity(`🧪 [LANE ${staleTargets.join('+').toUpperCase()} A/B ENTRY] Lane 1–3 SKIP (stale Dev 100%), ${staleTargets.join('+')} masuk eksekusi (initLP=${tracker.initLpPct.toFixed(1)}%)!`, 'lane4');
              await this.executeParallelEntry(mint, resolvedSymbol, Math.round(poolAgeSec), sec.waitedSeconds, sec.classification, resolvedName, poolCreatedAtMs, poolMode, staleTargets, rulesPassedAtMs, !w.pumpSwapBuyOnly);
            }
          }
          return;
        }

        // Refresh nama & simbol jika Dexscreener baru selesai meng-index selama masa pantau WS
        let resolvedSymbol = meta.symbol;
        let resolvedName = meta.name;
        if (resolvedSymbol === 'SYNDICATE') {
          const freshMeta = await this.resolvePoolMetadata(mint);
          resolvedSymbol = freshMeta.symbol;
          resolvedName = freshMeta.name;
        }

        // 6. Eksekusi Beli Bersamaan ke SEMUA LANE yang eligible
        const isLateEntry = Boolean(sec.lateGateOnly) || triggerLateForFixed;
        const normalTargets = this.resolveTargetLanes(poolMode, false, isLateEntry);
        if (normalTargets.length === 0) {
          this.watchRejectedDevHoldingBand(mint, resolvedSymbol, 'POLICY_NO_LONGER_ELIGIBLE');
          this.logActivity(`⏸️ [ALL LANES SKIPPED] ${resolvedSymbol} (${mint.slice(0, 8)}... | ${poolMode}, late=${isLateEntry}) ditahan oleh Regime ${this.adaptivePolicy.regime}`, 'lane5');
          return;
        }
        if (!normalTargets.includes('lane5')) {
          this.logActivity(`⏸️ [LANE 5 SKIP] Entry ${resolvedSymbol} (${poolMode}) ditahan oleh Regime ${this.adaptivePolicy.regime}`, 'lane5');
        }
        await this.executeParallelEntry(mint, resolvedSymbol, Math.round(poolAgeSec), sec.waitedSeconds, sec.classification, resolvedName, poolCreatedAtMs, poolMode, normalTargets, rulesPassedAtMs, !w.pumpSwapBuyOnly);
      } finally {
        this.pumpSwapPaper?.untrack(mint);
        this.wsPoolTrackers.delete(mint);
      }
    } catch (err: any) {
      this.logActivity(`⚠️ [ON-CHAIN TRIGGER ERROR] ${err?.message}`);
    } finally {
      this.processingSigs.delete(processingKey);
    }
  }

  private triggerEmergencyLpRemove(mint: string, sourceLabel: string): void {
    const tracker = this.wsPoolTrackers.get(mint);
    if (tracker) tracker.removed = true;
    this.pumpSwapPaper?.emergency(mint, 'EMERGENCY_LP_REMOVE');

    const shadow = this.shadowRejectedWatches.get(mint);
    if (shadow) {
      shadow.lpRemovalObserved = true;
      if (shadow.rejectReason !== POST_EXIT_SHADOW) {
        shadow.removed = true;
        shadow.removedAtSec = Math.max(0, Math.round((Date.now() - shadow.poolCreatedAtMs) / 1000));
        this.finalizeShadowRejectedWatch(mint, 'LP_REMOVED');
      } else {
        this.persistShadowState(true);
      }
    }

    for (const [laneId, lane] of Object.entries(this.lanes)) {
      if (lane.openPosition && lane.openPosition.mint === mint && !this.closingLanes.has(laneId)) {
        this.logActivity(`🚨 [EMERGENCY LP REMOVE] ${lane.name} mendeteksi FULL RUG (${sourceLabel}) pada ${lane.openPosition.symbol}! Cut darurat INSTAN!`, laneId);
        void this.closeLanePosition(laneId, 'EMERGENCY_LP_REMOVE');
      }
    }
    for (const dPos of [...this.detachedPositions]) {
      const dKey = `${dPos.laneId}:${dPos.mint}`;
      if (dPos.mint === mint && !this.closingDetachedKeys.has(dKey)) {
        this.logActivity(`🚨 [EMERGENCY LP REMOVE] ${dPos.symbol} (${dPos.laneId} BG) mendeteksi FULL RUG (${sourceLabel})! Cut darurat INSTAN!`, dPos.laneId);
        void this.closeDetachedPosition(dPos, 'EMERGENCY_LP_REMOVE');
      }
    }
  }

  private async handleWsRemoveLiquidityEvent(mint: string, ev: string, act: any): Promise<void> {
    const txHash = String(act.h || act.tx_hash || '');
    const dedupKey = `${mint}:${txHash || Math.floor(Date.now() / 1500)}`;
    if (this.seenWsRemoveKeys.has(dedupKey)) return;
    this.seenWsRemoveKeys.add(dedupKey);
    if (this.seenWsRemoveKeys.size > 500) {
      const first = this.seenWsRemoveKeys.values().next().value;
      if (first) this.seenWsRemoveKeys.delete(first);
    }

    const minFullSol = Number(this.adaptivePolicy.ignorePartialRemoveMinSol ?? 15);
    const solUsdRef = this.solPriceUsd > 0 ? this.solPriceUsd : 70;
    const wsSolAmt = Number(act.qa) > 0 ? Number(act.qa) : (Number(act.au || act.u || 0) / solUsdRef);

    // 1. Jika payload WS langsung menginformasikan penarikan mini (< 15 SOL), abaikan instan!
    if (wsSolAmt > 0 && wsSolAmt < minFullSol) {
      this.logActivity(`⚠️ [WS PARTIAL REMOVE DIABAIKAN] ${mint.slice(0, 8)}... hanya menarik ${wsSolAmt.toFixed(2)} SOL (<${minFullSol} SOL decoy). Posisi TETAP HOLD!`);
      return;
    }

    // 2. Jika payload WS jelas menarik >= 15 SOL, cut darurat instan!
    if (wsSolAmt >= minFullSol) {
      this.triggerEmergencyLpRemove(mint, `WS ${ev.toUpperCase()} ${wsSolAmt.toFixed(1)} SOL`);
      return;
    }

    // 3. Jika payload WS tidak mencantumkan nilai SOL (wsSolAmt == 0), verifikasi tx on-chain (~150ms) sebelum panic sell!
    const hasConcernedTarget =
      this.wsPoolTrackers.has(mint) ||
      this.shadowRejectedWatches.has(mint) ||
      Object.values(this.lanes).some((l) => l.openPosition?.mint === mint) ||
      this.detachedPositions.some((p) => p.mint === mint);
    if (!hasConcernedTarget) return;

    if (txHash) {
      const txInfo = await this.extractTxLaunchInfo(txHash);
      if (txInfo) {
        if (!txInfo.isRemoveAll && txInfo.solExtracted < minFullSol) {
          this.logActivity(`⚠️ [WS PARTIAL REMOVE VERIFIED] ${mint.slice(0, 8)}... on-chain hanya menarik +${txInfo.solExtracted.toFixed(2)} SOL (bukan RemoveAllLiquidity). Posisi TETAP HOLD!`);
          return;
        }
        this.triggerEmergencyLpRemove(mint, txInfo.isRemoveAll ? 'WS RemoveAllLiquidity' : `WS Remove +${txInfo.solExtracted.toFixed(1)} SOL`);
        return;
      }
    }

    // Fallback verifikasi AMM cepat jika RPC tx belum terindeks
    if (this.page && !this.page.isClosed()) {
      try {
        const wallet = this.currentWallet || DEFAULT_SWAP_WALLET;
        const routeCheck = await getBrowserBuySwapRoute(this.page, mint, wallet, 0.25, solUsdRef, this.settings.buySlippagePercent, 1);
        if (routeCheck.ok && routeCheck.impliedPriceUsd && routeCheck.impliedPriceUsd > 0) {
          this.logActivity(`⚠️ [WS REMOVE PALSU / PARTIAL] ${mint.slice(0, 8)}... pool masih likuid di AMM ($${routeCheck.impliedPriceUsd.toFixed(7)}). Abaikan panic sell!`);
          return;
        }
      } catch {}
    }

    this.triggerEmergencyLpRemove(mint, `WS ${ev.toUpperCase()}`);
  }

  private async handleOnchainRemoveLiquidity(sig: string, w: MonitoredSyndicateWallet, logStr: string = ''): Promise<void> {
    try {
      const openMints = new Set<string>();
      for (const lane of Object.values(this.lanes)) {
        if (lane.openPosition) openMints.add(lane.openPosition.mint);
      }
      for (const dPos of this.detachedPositions) {
        openMints.add(dPos.mint);
      }
      if (openMints.size === 0 && this.shadowRejectedWatches.size === 0 && this.wsPoolTrackers.size === 0) return;

      const isRemoveAllLog = logStr.includes('RemoveAllLiquidity');
      const txInfo = await this.extractTxLaunchInfo(sig);
      const removedMint = txInfo?.mint;
      if (!removedMint) return;

      const isTracked = openMints.has(removedMint) || this.shadowRejectedWatches.has(removedMint) || this.wsPoolTrackers.has(removedMint);
      if (!isTracked) return;

      const minFullSol = Number(this.adaptivePolicy.ignorePartialRemoveMinSol ?? 15);
      const isFullRug = isRemoveAllLog || txInfo.isRemoveAll || txInfo.solExtracted >= minFullSol;
      if (!isFullRug) {
        this.logActivity(`⚠️ [RPC PARTIAL REMOVE DIABAIKAN] ${w.label} hanya menarik +${txInfo.solExtracted.toFixed(2)} SOL (<${minFullSol} SOL decoy) pada ${removedMint.slice(0, 8)}... Posisi TETAP HOLD!`);
        return;
      }

      this.triggerEmergencyLpRemove(removedMint, `RPC ${w.label} (${isRemoveAllLog || txInfo.isRemoveAll ? 'RemoveAllLiquidity' : `+${txInfo.solExtracted.toFixed(1)} SOL`})`);
    } catch {}
  }

  private syncDynamicRpcSubscriptions(logNew = false): void {
    if (!this.rpcWs || this.rpcWs.readyState !== WebSocket.OPEN) return;
    const wallets = getDynamicMonitoredWallets();
    for (const w of wallets) {
      if (this.subscribedAddrs.has(w.addr)) continue;
      this.subscribedAddrs.add(w.addr);
      const reqId = this.nextRpcSubReqId++;
      this.pendingSubById.set(reqId, w);
      this.rpcWs.send(JSON.stringify({
        jsonrpc: '2.0',
        id: reqId,
        method: 'logsSubscribe',
        params: [
          { mentions: [w.addr] },
          { commitment: w.pumpSwapBuyOnly ? 'confirmed' : 'processed' }
        ]
      }));
      if (logNew) {
        this.logActivity(`🆕 [SOLANA RPC WS] Auto-subscribed wallet baru: ${w.label} (${w.addr.slice(0, 8)}...)`);
      }
    }
  }

  private connectSolanaRpcWs(): void {
    if (this.rpcWs) {
      try { this.rpcWs.terminate(); } catch {}
      this.rpcWs = null;
    }
    const wsUrl = getSolanaRpcWsUrl();
    const wallets = getDynamicMonitoredWallets();

    try {
      this.rpcWs = new WebSocket(wsUrl);
      this.subIdToWallet.clear();
      this.subscribedAddrs.clear();
      this.pendingSubById.clear();

      this.rpcWs.on('open', () => {
        this.logActivity(`🟢 [SOLANA RPC WS] Terhubung ke ${wsUrl}. Subscribing ${wallets.length} wallet jaringan sindikat (Lead MM, Devs, & Core Bundlers)...`);
        this.syncDynamicRpcSubscriptions(false);

        if (this.rpcWsPingTimer) clearInterval(this.rpcWsPingTimer);
        this.rpcWsPingTimer = setInterval(() => {
          if (this.rpcWs?.readyState === WebSocket.OPEN) {
            this.rpcWs.ping();
            this.syncDynamicRpcSubscriptions(true);
          }
        }, 30000);
      });

      this.rpcWs.on('message', async (data: WebSocket.Data) => {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.result !== undefined && typeof msg.id === 'number') {
            const w = this.pendingSubById.get(msg.id);
            this.pendingSubById.delete(msg.id);
            if (w) {
              this.subIdToWallet.set(msg.result, w);
              if (w.pumpSwapBuyOnly) this.logActivity(`🟢 [SOLANA RPC WS] Lead terpantau: ${w.label} · pembelian PumpSwap terverifikasi`);
            }
            return;
          }

          if (msg.method === 'logsNotification') {
            const subId = msg.params?.subscription;
            const w = this.subIdToWallet.get(subId);
            const value = msg.params?.result?.value;
            const sig = value?.signature;
            if (sig) {
              const seenKey = w?.pumpSwapBuyOnly ? `${w.addr}:${sig}` : sig;
              if (this.seenRpcSigs.has(seenKey)) return;
              this.seenRpcSigs.add(seenKey);
              if (this.seenRpcSigs.size > 2000) {
                const first = this.seenRpcSigs.values().next().value;
                if (first) this.seenRpcSigs.delete(first);
              }
            }

            if (w && sig) {
              if (w.pumpSwapBuyOnly) {
                if (!value.err && hasPumpSwapTradeLogs((value.logs || []).join(' '))) {
                  void this.handleOnchainSyndicateTrigger(sig, w);
                }
                return;
              }
              // Catat urutan balapan bundler
              this.recordBundlerRace(w, sig);

              // Cek apakah ini genesis pool dari Dev atau Lead MM 50 SOL snipe
              const logs = msg.params?.result?.value?.logs || [];
              const logStr = logs.join(' ');

              // Emergency Rug Monitor: jika Dev memanggil RemoveAllLiquidity / RemoveLiquidity / Withdraw pada DAMM v2 atau PumpSwap, segera cek mint & cut posisi terbuka
              const isDevRemoveLiquidity =
                w.role === 'DEV' &&
                (logStr.includes('RemoveAllLiquidity') ||
                  logStr.includes('RemoveLiquidity') ||
                  (logStr.includes('Instruction: Withdraw') &&
                    (logStr.includes('cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG') ||
                      logStr.includes('pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA'))));
              if (isDevRemoveLiquidity) {
                void this.handleOnchainRemoveLiquidity(sig, w, logStr);
              }

              // Catatan: Dev 4..9 (DAMM v2 creators) hanya dipakai untuk pantau RemoveAllLiquidity/RemoveLiquidity/Withdraw,
              // JANGAN dipakai sebagai trigger isDevGenesis karena mereka membuat pool Mode A di LP=100% (1-3s sebelum F393 snipe)
              const isRemoveOnlyDev =
                w.addr === '7J3b2sruLiMpqDFE7wynuZxXJDteQMSYiTJZmo5gPqjx' ||
                w.addr === 'BvhEc2FphKVWCXuo4zVHUCDjNynZPr4DeR5qurumLBH7' ||
                w.addr === 'GiCw479Kttyqt1iqPAaiVMP2cEXGLHqEXcPZNp2ctVc2' ||
                w.addr === 'B7ghADk8orw7uxoNRtzyyzpoVbNs3q9CuDW4TivFSPoc' ||
                w.addr === '9E1A9N841pexJxw6mfD5dvsa5aDDBGR2hCoj9TVjoMqR' ||
                w.addr === '8oasXgKUNY8d7erp9Ldq2GEiVfwGthnE8p89iGa16Rrb';
              const isDevGenesis =
                w.role === 'DEV' &&
                !isRemoveOnlyDev &&
                !isDevRemoveLiquidity &&
                (
                  logStr.includes('Initialize') ||
                  logStr.includes('CreatePool') ||
                  logStr.includes('AddLiquidity') ||
                  logStr.includes('cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG') ||
                  logStr.includes('pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA') ||
                  logStr.includes('Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB') ||
                  logStr.includes('675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8')
                );

              const isLeadMmSnipe = w.role === 'LEAD_MM';

              if (isDevGenesis || isLeadMmSnipe) {
                this.logActivity(`⚡ [SOLANA RPC TRIGGER] Terdeteksi aksi ${w.label}! Sig: ${sig.slice(0, 16)}...`);
                void this.handleOnchainSyndicateTrigger(sig, w);
              } else if (w.role === 'DEV' && !isDevRemoveLiquidity && this.shadowRejectedWatches.size > 0 && /Initialize|CreatePool|AddLiquidity|Instruction: (?:Buy|Swap)/.test(logStr)) {
                void this.observeOnchainShadowEntry(sig, w);
              }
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

  private async checkTokenSecurityOnce(
    mint: string,
    tracker?: WsPoolTracker
  ): Promise<{ safe: boolean; reason?: string; devPct?: number; trapDetected?: boolean }> {
    if (!this.page || this.page.isClosed()) return { safe: true };
    if (tracker && tracker.devHoldingBandConfig === undefined) {
      tracker.devHoldingBandConfig = readDevHoldingBandConfig(this.dataDir);
    }
    // The exception needs the WS signal context so fixed lanes cannot inherit it.
    const bandConfig = tracker ? tracker.devHoldingBandConfig : null;
    try {
      const devWallet = this.settings.targetDevWallet;
      const res = await this.page.evaluate(async ({ m, devAddr }) => {
        try {
          const [rDev, rHolders, rBundler, rStat] = await Promise.all([
            fetch('/api/v1/token_dev_info/sol/' + m, { credentials: 'include' }).then(r => r.json()).catch(() => null),
            fetch('/vas/api/v1/token_holders/sol/' + m + '?limit=10', { credentials: 'include' }).then(r => r.json()).catch(() => null),
            fetch('/api/v1/token_bundler_stat/sol/' + m, { credentials: 'include' }).then(r => r.json()).catch(() => null),
            fetch('/api/v1/token_stat/sol/' + m, { credentials: 'include' }).then(r => r.json()).catch(() => null)
          ]);
          return { dev: rDev?.data || null, holders: rHolders?.data?.list || [], bundler: rBundler?.data || null, stat: rStat?.data || null };
        } catch {
          return null;
        }
      }, { m: mint, devAddr: devWallet });

      if (res) {
        // 1. The configured band admits only Lane 5; all other security gates still run.
        let devHoldingPct = 0;
        let detectedCreator: string = res.dev?.creator_address || res.stat?.creator || '';

        const gmgnCreator = gmgnCreatorFromSecurity(res);
        if (gmgnCreator) {
          // Security calls can have no tracker, or a signal-local tracker that
          // differs from the map entry. Keep the result by mint, never erase it
          // when a later partial GMGN response omits the creator.
          this.gmgnCreators.set(mint, gmgnCreator);
          if (tracker?.mint === mint) tracker.creatorId = gmgnCreator;
          const currentTracker = this.wsPoolTrackers.get(mint);
          if (currentTracker) currentTracker.creatorId = gmgnCreator;
        }

        // Indikator A: Dari creator_token_balance (terhadap total supply standar 1 Milyar)
        if (res.dev?.creator_token_balance) {
          const bal = Number(res.dev.creator_token_balance);
          if (bal > 0) {
            devHoldingPct = Math.max(devHoldingPct, (bal / 1_000_000_000) * 100);
          }
        }

        // Indikator B: Dari creator_hold_rate (dari token_stat GMGN)
        if (res.stat?.creator_hold_rate) {
          const rate = Number(res.stat.creator_hold_rate);
          if (rate > 0) {
            devHoldingPct = Math.max(devHoldingPct, rate <= 1 ? rate * 100 : rate);
          }
        }

        // Indikator C: Dari daftar holders on-chain (tag creator atau devWallet)
        if (Array.isArray(res.holders) && res.holders.length > 0) {
          for (const h of res.holders) {
            const isDev = h.address === devWallet || h.is_creator === true || (Array.isArray(h.maker_token_tags) && h.maker_token_tags.includes('creator'));
            if (isDev) {
              if (!detectedCreator && h.address) detectedCreator = h.address;
              const pctFromBalance = h.balance ? (Number(h.balance) / 1_000_000_000) * 100 : 0;
              if (pctFromBalance > 0) {
                devHoldingPct = Math.max(devHoldingPct, pctFromBalance);
              }
            }
          }
        }

        // Indikator D: Fallback ke top_10_holder_rate HANYA jika data dev murni belum ada sama sekali
        if (devHoldingPct === 0 && res.dev?.top_10_holder_rate) {
          const rate = Number(res.dev.top_10_holder_rate);
          if (rate > 0) {
            devHoldingPct = rate <= 1 ? rate * 100 : rate;
          }
        }

        // Fractional API rates/balances can produce 55.00000000000001 for exactly 55%.
        // Normalize only the new gate; disabled/missing config retains legacy behavior.
        if (bandConfig) devHoldingPct = Math.round(devHoldingPct * 1e9) / 1e9;
        const maxDevPct = this.settings.maxDevHoldingPercent ?? 55.0;
        const band = classifyDevHoldingBand(devHoldingPct, bandConfig);
        const rejectLimit = bandConfig && devHoldingPct > bandConfig.maxInclusive ? bandConfig.maxInclusive : maxDevPct;
        if ((bandConfig && devHoldingPct > bandConfig.maxInclusive) || (devHoldingPct > maxDevPct && !band)) {
          return {
            safe: false,
            reason: `DEV_HOLDING_EXCESSIVE (${devHoldingPct.toFixed(1)}% > ${rejectLimit}% max limit - high quick dump risk)`,
            devPct: devHoldingPct
          };
        }
        // Keep the risk class through rechecks even if holdings subsequently drop.
        if (tracker && band) tracker.devHoldingBand = band;

        // 2. Guard Anti Single-Token Burner Dev Trap (Koin Boneka Jebakan Rugpull Sekali Pakai)
        // Memeriksa apakah creator adalah dompet burner sekali pakai (tanpa riwayat token sebelumnya & tanpa kehadiran sindikat)
        const creatorCreatedCount = Number(res.stat?.creator_created_count ?? 0);
        const bundlerCount = Number(res.bundler?.bundler_count || 0);
        const top10Rate = Number(res.stat?.top_10_holder_rate || res.dev?.top_10_holder_rate || 0);
        const knownDevs = getKnownSyndicateDevWallets(this.settings.targetDevWallet);
        const isKnownSyndicateDev = Boolean(detectedCreator && knownDevs.has(detectedCreator));
        const synBundlerInWave = tracker ? tracker.syndicateBundlers.size : 0;

        // Jebakan terkonfirmasi jika:
        // - Dev hanya punya <= 1 token (creatorCreatedCount <= 1)
        // - Creator BUKAN Dev sindikat terverifikasi (Dev 1..17)
        // - Gelombang WS TIDAK mengandung bundler sindikat resmi (synBundlerInWave === 0)
        // - GMGN bundler count < 4 (tidak ada pasukan bundler)
        // - Top 10 holder rate < 5% (tidak ada akumulasi pasukan)
        if (creatorCreatedCount <= 1 && !isKnownSyndicateDev && synBundlerInWave === 0 && bundlerCount < 4 && top10Rate < 0.05) {
          const trapReason = `SINGLE_TOKEN_BURNER_DEV_TRAP (devTokens=${creatorCreatedCount}, bundlers=${bundlerCount}<4, synBund=${synBundlerInWave}, top10=${(top10Rate * 100).toFixed(1)}%<5%)`;
          this.logActivity(`🚨 [AUTO-REJECT TRAP] ${mint.slice(0, 8)}... terdeteksi sebagai koin boneka sekali pakai (Burner Dev Trap): ${trapReason}`);
          return {
            safe: false,
            trapDetected: true,
            reason: trapReason,
            devPct: devHoldingPct
          };
        }

        return { safe: true, devPct: devHoldingPct };
      }
      return { safe: true };
    } catch {
      return { safe: true };
    }
  }

  private async checkTokenSecurity(
    mint: string,
    poolCreatedAtMs?: number,
    tracker?: WsPoolTracker
  ): Promise<{ safe: boolean; staleDevOnly?: boolean; lateGateOnly?: boolean; resolvedPoolMode?: 'MODE_A' | 'MODE_B'; reason?: string; devPct?: number; waitedSeconds: number; classification: string }> {
    const startMs = Date.now();
    const originMs = poolCreatedAtMs || startMs;
    const configuredGateSec = Math.max(35, Math.min(180, Number(this.adaptivePolicy.wsGateMaxPoolAgeSeconds) || 35));
    const lane5CanExtendGate = !this.adaptivePolicy.pauseEntries && this.adaptivePolicy.allowModeA !== false;

    // Jika tidak ada tracker WS (misal panggilan tanpa WS), fallback ke cek API sekali
    if (!tracker) {
      const sec = await this.checkTokenSecurityOnce(mint);
      return sec.safe
        ? { ...sec, resolvedPoolMode: 'MODE_A', waitedSeconds: 0, classification: '⚡ INSTANT (0s)' }
        : { ...sec, resolvedPoolMode: 'MODE_A', waitedSeconds: 0, classification: sec.trapDetected ? '🚨 REJECTED_TRAP' : '⛔ REJECTED' };
    }

    const initPoolAgeSec = Math.max(0, Math.floor((startMs - originMs) / 1000));
    const initModeB = !tracker.isPumpSwap && tracker.initLpPct >= 95 && tracker.currentLpPct >= 90 && initPoolAgeSec >= 15;
    const effectiveGateSec = !initModeB && lane5CanExtendGate ? configuredGateSec : 35;
    const maxPoolWaitMs = effectiveGateSec * 1000;
    this.logActivity(`⏳ [WS TICK GATE] Memantau gelombang bundler real-time via WebSocket untuk ${mint.slice(0, 8)}... (Mode: ${initModeB ? 'B/Migrated' : (tracker.isPumpSwap ? 'A/PumpSwap' : 'A/Direct')} | LP Awal: ${tracker.initLpPct.toFixed(1)}% | Target: >=18 buyers & >=8 SOL masuk <=${initModeB ? '30s & wait <3s' : `${effectiveGateSec}s`})`);

    let lastLogSec = -3;
    let prefetchedSecPromise: Promise<{ safe: boolean; reason?: string; devPct?: number; trapDetected?: boolean }> | null = null;

    while (true) {
      const now = Date.now();
      const poolAgeSec = Math.floor((now - originMs) / 1000);
      const waitedSec = Math.max(0, Math.floor((now - startMs) / 1000));
      const isModeB = !tracker.isPumpSwap && tracker.initLpPct >= 95 && tracker.currentLpPct >= 90 && initPoolAgeSec >= 15;

      // Pre-fetch security API di background lebih awal agar 0ms delay saat gate tembus
      if (!prefetchedSecPromise && (tracker.uniqueBuyers.size >= 10 || waitedSec >= 1)) {
        prefetchedSecPromise = this.checkTokenSecurityOnce(mint, tracker);
      }

      // 1. Jika dev menarik LP di tengah masa tunggu WS -> tolak instan
      // Catatan PumpSwap: pembelian agresif (buy) menurunkan estimasi token reserve currentLpPct menuju 0%
      // padahal likuiditas SOL justru bertambah; maka pada PumpSwap hanya tolak jika tracker.removed === true.
      if (tracker.removed || (!tracker.isPumpSwap && tracker.currentLpPct < 10)) {
        this.logActivity(`⛔ [WS TICK GATE REJECT +${waitedSec}s] Likuiditas pool ditarik/kering sebelum konfirmasi (manLP=${tracker.currentLpPct.toFixed(1)}%, removed=${tracker.removed}).`);
        return {
          safe: false,
          reason: `POOL_REMOVED_DURING_GATE (manLP=${tracker.currentLpPct.toFixed(1)}%)`,
          devPct: tracker.currentLpPct,
          waitedSeconds: waitedSec,
          classification: '⛔ REJECTED_EARLY_REMOVE',
        };
      }

      // 1a. Anti-Trap Berbasis Rasio LP <= 55% (Meteora DAMM v2) atau <= 1% saat lahir (PumpSwap)
      const lowLpGatePct = tracker.isPumpSwap ? 1.0 : 55.0;
      if (tracker.initLpPct <= lowLpGatePct || (!tracker.isPumpSwap && tracker.currentLpPct <= lowLpGatePct && tracker.addBuySol < 20.0)) {
        this.logActivity(`⛔ [LOW LP RATIO REJECT +${waitedSec}s | pool ${poolAgeSec}s] Rasio LP terlalu tipis terdeteksi (manLP=${tracker.currentLpPct.toFixed(1)}%, initLP=${tracker.initLpPct.toFixed(1)}%, leadMM=${tracker.leadMmBuySol.toFixed(1)} SOL, addBuy=${tracker.addBuySol.toFixed(1)} SOL). Menolak entry!`);
        return {
          safe: false,
          reason: `LOW_LP_RATIO_TRAP (manLP=${tracker.currentLpPct.toFixed(1)}%, initLP=${tracker.initLpPct.toFixed(1)}%)`,
          devPct: tracker.currentLpPct,
          waitedSeconds: waitedSec,
          classification: '⛔ REJECTED_LOW_LP_RATIO',
        };
      }

      // 1b. Mode B Anti-Late-Entry Guard: cegah telat masuk di depan peluru 3azG8rmt (seperti 7ewWriQ1 age=35s, wait=4s)
      // Pastikan hanya menolak jika umur mint asli sudah tua (>=25s dgn wait>=3s, atau >32s), BUKAN saat pool baru lahir!
      if (isModeB && (poolAgeSec > 32 || (poolAgeSec >= 25 && waitedSec >= 3))) {
        this.logActivity(`⛔ [MODE B ANTI-LATE REJECT +${waitedSec}s | pool ${poolAgeSec}s] Terlambat masuk di pool migrated (risiko tabrak shakeout 3azG8rmt @0s). Menolak entry!`);
        return {
          safe: false,
          reason: `MODE_B_LATE_ENTRY_SHAKEOUT_RISK (wait=${waitedSec}s, poolAge=${poolAgeSec}s)`,
          devPct: tracker.currentLpPct,
          waitedSeconds: waitedSec,
          classification: '⛔ REJECTED_MODE_B_LATE',
        };
      }

      const netAddedSol = tracker.addBuySol - tracker.addSellSol;

      // 1c. Deteksi Migrasi / Gelombang PumpSwap via DexScreener bila GMGN WS tertinggal pada token multi-pool (kasus RED/CrxK71uK/INFINITE)
      if (!isModeB && waitedSec >= 10 && tracker.addBuySol < 8.0) {
        const lastProbe = this.pumpSwapProbeCache.get(mint)?.checkedAt || 0;
        if (now - lastProbe >= 5000) {
          this.pumpSwapProbeCache.set(mint, { checkedAt: now });
          const psStats = await this.fetchLivePumpSwapStats(mint);
          if (psStats?.found) {
            const wasPumpSwap = tracker.isPumpSwap;
            tracker.isPumpSwap = true;
            if (psStats.pairAddress && !tracker.pumpSwapPoolAddress) {
              tracker.pumpSwapPoolAddress = psStats.pairAddress;
            }
            if (!wasPumpSwap) {
              void this.ensureTokenSubscribed(mint, true);
              this.logActivity(`🔄 [PUMPSWAP PAIR DETECTED +${waitedSec}s] ${mint.slice(0, 8)}... bermigrasi ke PumpSwap (pool ${psStats.pairAddress?.slice(0, 8) || 'AUTO'}, liq $${Math.round(psStats.liqUsd)}, buys5m=${psStats.buys5m}).`);
            }
            if (psStats.live) {
              const isLateWave = poolAgeSec > 35;
              const secApi = await this.checkTokenSecurityOnce(mint, tracker);
              if (secApi.safe) {
                const label = `⚡ PUMPSWAP MIGRATED (+${waitedSec}s)`;
                this.logActivity(`✅ [PUMPSWAP GRADUATION CONFIRMED +${waitedSec}s | pool ${poolAgeSec}s] DexScreener PumpSwap aktif: buys5m=${psStats.buys5m} | vol5m=$${Math.round(psStats.vol5mUsd)} | liq=$${Math.round(psStats.liqUsd)}${isLateWave ? ' (LATE->L5)' : ''} -> ENTRY!`);
                return {
                  safe: true,
                  lateGateOnly: isLateWave,
                  resolvedPoolMode: 'MODE_A',
                  devPct: tracker.currentLpPct,
                  waitedSeconds: waitedSec,
                  classification: label,
                };
              }
            }
          }
        }
      }

      // 2. Cek Konfirmasi Gelombang Bundler dari hitungan manual WS tick-by-tick
      if (tracker.addBuySol >= 8.0 && tracker.uniqueBuyers.size >= 18 && netAddedSol >= 3.0) {
        const isLateWave = poolAgeSec > 35;
        // Double-check cepat API Dev wallet (refresh jika konfirmasi datang >35s atau jika trap terdeteksi awal agar status terbaru akurat)
        let secApi = await (prefetchedSecPromise || this.checkTokenSecurityOnce(mint, tracker));
        if (!secApi.safe && (isLateWave || secApi.trapDetected)) {
          secApi = await this.checkTokenSecurityOnce(mint, tracker);
        }
        if (!secApi.safe) {
          const isStaleDev100 =
            Boolean(secApi.reason && secApi.reason.includes('DEV_HOLDING_EXCESSIVE')) &&
            tracker.initLpPct > 55.0 &&
            (secApi.devPct ?? 0) >= 95.0;
          return {
            safe: false,
            staleDevOnly: isStaleDev100,
            lateGateOnly: isLateWave,
            resolvedPoolMode: isModeB ? 'MODE_B' : 'MODE_A',
            reason: secApi.reason,
            devPct: secApi.devPct,
            waitedSeconds: waitedSec,
            classification: isStaleDev100 ? `🧪 NO-DEV-STALE (+${waitedSec}s)` : (secApi.trapDetected ? '🚨 REJECTED_TRAP' : '⛔ REJECTED_DEV_API'),
          };
        }
        const label = `⚡ WS CONFIRMED (+${waitedSec}s)`;
        this.logActivity(`✅ [WS BUNDLER CONFIRMED +${waitedSec}s | pool ${poolAgeSec}s] uniqB=${tracker.uniqueBuyers.size} | synBund=${tracker.syndicateBundlers.size} | addBuy=${tracker.addBuySol.toFixed(1)} SOL | net=+${netAddedSol.toFixed(1)} SOL | manLP=${tracker.currentLpPct.toFixed(1)}% | mode=${isModeB ? 'B' : (tracker.isPumpSwap ? 'A/PumpSwap' : 'A')}${isLateWave ? ' (LATE->L5)' : ''} -> ENTRY!`);
        return {
          safe: true,
          lateGateOnly: isLateWave,
          resolvedPoolMode: isModeB ? 'MODE_B' : 'MODE_A',
          devPct: tracker.currentLpPct,
          waitedSeconds: waitedSec,
          classification: label,
        };
      }

      // 3. Batas waktu tunggu habis (gelombang tidak terbentuk) -> Aborted Launch!
      if (now - originMs >= maxPoolWaitMs) {
        this.logActivity(`⛔ [WS GATE TIMEOUT @pool ${poolAgeSec}s/${effectiveGateSec}s] Gelombang bundler tidak terbentuk (uniqB=${tracker.uniqueBuyers.size}, synBund=${tracker.syndicateBundlers.size}, addBuy=${tracker.addBuySol.toFixed(1)} SOL, net=${netAddedSol.toFixed(1)} SOL, manLP=${tracker.currentLpPct.toFixed(1)}%). Menolak aborted launch!`);
        return {
          safe: false,
          reason: `ABORTED_OR_NO_BUNDLER_WAVE (uniqB=${tracker.uniqueBuyers.size}, synBund=${tracker.syndicateBundlers.size}, addBuy=${tracker.addBuySol.toFixed(1)} SOL, net=${netAddedSol.toFixed(1)} SOL)`,
          devPct: tracker.currentLpPct,
          waitedSeconds: waitedSec,
          classification: '⛔ REJECTED_NO_BUNDLER',
        };
      }

      // 4. Periodik log setiap 3 detik agar transparan di dashboard & journal
      if (waitedSec - lastLogSec >= 3) {
        lastLogSec = waitedSec;
        this.logActivity(`⏳ [WS GATE +${waitedSec}s | pool ${poolAgeSec}s] uniqB=${tracker.uniqueBuyers.size}/18 | synBund=${tracker.syndicateBundlers.size} | addBuy=${tracker.addBuySol.toFixed(1)}/8 SOL | net=${netAddedSol >= 0 ? '+' : ''}${netAddedSol.toFixed(1)} SOL | manLP=${tracker.currentLpPct.toFixed(1)}%`);
      }

      await new Promise((r) => setTimeout(r, 500));
    }
  }

  private loadAdaptivePolicy(logChanges: boolean = false): void {
    const p = join(this.dataDir, 'flash-adaptive-policy.json');
    if (!existsSync(p)) return;
    try {
      const raw = JSON.parse(readFileSync(p, 'utf8'));
      const next: AdaptiveLanePolicy = {
        ...DEFAULT_ADAPTIVE_POLICY,
        ...raw,
      };
      const prev = this.adaptivePolicy;
      const changed =
        !prev ||
        prev.updatedAtMs !== next.updatedAtMs ||
        prev.regime !== next.regime ||
        prev.pauseEntries !== next.pauseEntries ||
        prev.tpPercent !== next.tpPercent ||
        prev.trailingTriggerPercent !== next.trailingTriggerPercent ||
        prev.trailingDistancePercent !== next.trailingDistancePercent ||
        prev.hardTimeoutSeconds !== next.hardTimeoutSeconds ||
        prev.maxPoolAgeSeconds !== next.maxPoolAgeSeconds ||
        prev.stopLossPercent !== next.stopLossPercent ||
        prev.allowNoDevStale !== next.allowNoDevStale ||
        prev.enableStall4sGuard !== next.enableStall4sGuard ||
        prev.wsGateMaxPoolAgeSeconds !== next.wsGateMaxPoolAgeSeconds ||
        prev.zeroLagMinBundlerDumpUsd !== next.zeroLagMinBundlerDumpUsd ||
        prev.ignorePartialRemoveMinSol !== next.ignorePartialRemoveMinSol;

      this.adaptivePolicy = next;

      // Sinkronkan ke LANES.lane5 dan lane object agar UI & executor selalu 1 sumber kebenaran
      const trailStr = next.trailingTriggerPercent && next.trailingDistancePercent
        ? `Trail +${next.trailingTriggerPercent}%/-${next.trailingDistancePercent}%`
        : 'No-Trail';
      const stallStr = next.enableStall4sGuard === false ? 'Stall4s OFF' : 'Stall4s ON';
      const gateStr = `Gate ${next.wsGateMaxPoolAgeSeconds ?? 35}s`;
      const desc = `[${next.regime}] ${next.pauseEntries ? '⏸️ STANDBY' : `TP +${next.tpPercent}% · ${trailStr} · TO ${next.hardTimeoutSeconds}s (Cap ${next.maxPoolAgeSeconds}s) · ${gateStr} · ${stallStr} · SL ${next.stopLossPercent}%`}`;
      LANES.lane5.tpPercent = Number(next.tpPercent) || 22.0;
      LANES.lane5.trailingTriggerPercent = next.trailingTriggerPercent;
      LANES.lane5.trailingDistancePercent = next.trailingDistancePercent;
      LANES.lane5.hardTimeoutSeconds = Number(next.hardTimeoutSeconds) || 22;
      LANES.lane5.stopLossPercent = Number(next.stopLossPercent) || -14.0;
      LANES.lane5.description = desc;

      if (this.lanes.lane5) {
        this.lanes.lane5.description = desc;
      }

      // initLanes still needs the on-disk positions during the initial policy load.
      if (changed && this.lanes.lane5) {
        const observedAtMs = Date.now();
        const adaptivePositions = [this.lanes.lane5?.openPosition, ...this.detachedPositions.filter(p => p.laneId === 'lane5')];
        for (const pos of adaptivePositions) {
          if (pos) observeTradePolicy(pos, next, observedAtMs);
        }
        if (logChanges) {
          this.logActivity(`🧠 [ADAPTIVE POLICY RELOAD] Regime: ${next.regime} | ${desc} | Alasan: ${next.planSummary || next.reason}`, 'lane5');
        }
        this.persistMultiLaneState();
      }
    } catch {}
  }

  /** Evaluasi ulang Top-5 & promote pemenang #1 secara non-blocking pasca-trade/shadow untuk next trade. */
  private triggerAutoPromoteAsync(triggerLabel: string): void {
    if (this.autoPromoteInFlight) return;
    this.autoPromoteInFlight = true;
    try {
      const helperPath = fileURLToPath(new URL('./adaptive-lane-helper.mjs', import.meta.url));
      execFile('node', [helperPath, 'auto-promote', '--trigger', triggerLabel], { timeout: 15000 }, (err, stdout, stderr) => {
        this.autoPromoteInFlight = false;
        if (err) {
          this.logActivity(`⚠️ [AUTO-PROMOTE GAGAL] ${triggerLabel}: ${stderr?.trim() || err.message}`, 'lane5');
          return;
        }
        const summary = stdout.trim().split('\n')[0] || triggerLabel;
        this.logActivity(`⚡ [NEXT TRADE READY] ${summary}`, 'lane5');
        this.loadAdaptivePolicy(true);
      });
    } catch {
      this.autoPromoteInFlight = false;
    }
  }

  private getEntryGateLimits(isModeBCandidate: boolean): {
    fixedMaxDelaySec: number;
    effectiveMaxDelaySec: number;
  } {
    const baseMaxDelay = this.settings.maxEntryDelaySeconds || 15;
    const fixedMaxDelaySec = isModeBCandidate ? Math.max(baseMaxDelay, 32) : baseMaxDelay;
    const lane5CanExtend = !this.adaptivePolicy.pauseEntries && this.adaptivePolicy.allowModeA !== false;
    const lane5GateSec = lane5CanExtend
      ? Math.max(35, Math.min(180, Number(this.adaptivePolicy.wsGateMaxPoolAgeSeconds) || 35))
      : fixedMaxDelaySec;
    return {
      fixedMaxDelaySec,
      effectiveMaxDelaySec: Math.max(fixedMaxDelaySec, lane5GateSec),
    };
  }

  private isLane5Eligible(poolMode: 'MODE_A' | 'MODE_B', isStaleDev: boolean): boolean {
    if (this.adaptivePolicy.pauseEntries) return false;
    if (isStaleDev && !this.adaptivePolicy.allowNoDevStale) return false;
    if (poolMode === 'MODE_A' && this.adaptivePolicy.allowModeA === false) return false;
    if (poolMode === 'MODE_B' && this.adaptivePolicy.allowModeB === false) return false;
    return true;
  }

  private resolveTargetLanes(
    poolMode: 'MODE_A' | 'MODE_B',
    isStaleDev: boolean,
    lateGateOnly: boolean = false
  ): Array<'lane1' | 'lane2' | 'lane3' | 'lane4' | 'lane5'> {
    if (lateGateOnly) {
      // Lewat 35s hanya Lane 5 yang masuk agar Lane 1-4 (Cap 36s-75s) tidak insta-exit saat beli
      return this.isLane5Eligible(poolMode, isStaleDev) ? ['lane5'] : [];
    }
    const targets: Array<'lane1' | 'lane2' | 'lane3' | 'lane4' | 'lane5'> = isStaleDev
      ? ['lane4']
      : ['lane1', 'lane2', 'lane3', 'lane4'];
    if (this.isLane5Eligible(poolMode, isStaleDev)) targets.push('lane5');
    return targets;
  }

  private startSettingsWatcher(): void {
    if (this.settingsWatcherTimer) clearInterval(this.settingsWatcherTimer);
    this.settingsWatcherTimer = setInterval(() => {
      try {
        this.loadAdaptivePolicy(true);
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
          if (raw.stakeUsd !== undefined && raw.stakeUsd !== this.settings.stakeUsd) {
            this.settings.stakeUsd = raw.stakeUsd;
            changed = true;
          }
          if (raw.activeRealLane !== undefined && raw.activeRealLane !== this.settings.activeRealLane) {
            this.settings.activeRealLane = raw.activeRealLane;
            changed = true;
          }
          if (raw.targetDevWallet && raw.targetDevWallet !== this.settings.targetDevWallet) {
            this.settings.targetDevWallet = raw.targetDevWallet;
            changed = true;
            this.connectSolanaRpcWs();
          }
          if (raw.maxDevHoldingPercent !== undefined && raw.maxDevHoldingPercent !== this.settings.maxDevHoldingPercent) {
            this.settings.maxDevHoldingPercent = raw.maxDevHoldingPercent;
            changed = true;
          }
          if (raw.maxRealBuys !== undefined && raw.maxRealBuys !== this.settings.maxRealBuys) {
            this.settings.maxRealBuys = raw.maxRealBuys;
            changed = true;
          }
          if (raw.realBuysCount !== undefined && raw.realBuysCount !== this.settings.realBuysCount) {
            this.settings.realBuysCount = raw.realBuysCount;
            changed = true;
          }
          if (changed) {
            const buyLimitStr = (this.settings.maxRealBuys && this.settings.maxRealBuys > 0) ? `${this.settings.realBuysCount || 0}/${this.settings.maxRealBuys}` : `${this.settings.realBuysCount || 0} (Unlimited)`;
            this.logActivity(`🔄 [HOT CONFIG RELOAD] Mode: ${this.settings.dryRun ? 'DRY_RUN' : 'REAL (' + this.settings.activeRealLane.toUpperCase() + ')'} | Enabled: ${this.settings.enabled} | Modal: $${this.settings.stakeUsd} USD | RealBuy: ${buyLimitStr} | MaxDev: ${this.settings.maxDevHoldingPercent}%`);
          }
        }
      } catch {}
    }, 3000);
  }

  private async ensureCdpIsolationProxy(): Promise<string> {
    if (this.proxyServer) {
      return `http://127.0.0.1:${this.proxyPort}`;
    }

    const verRes = await fetch(`${this.cdpEndpoint}/json/version`);
    const verData = await verRes.json();
    const chromeBrowserWsUrl = verData.webSocketDebuggerUrl;
    const WHALE_TAB_ADDRESS = '3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34';

    await new Promise<void>((resolve) => {
      this.proxyServer = createServer((req, res) => {
        if (req.url && req.url.startsWith('/json/version')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ...verData, webSocketDebuggerUrl: `ws://127.0.0.1:${this.proxyPort}/devtools/browser/isolated` }));
          return;
        }
        res.writeHead(404).end();
      });

      this.proxyWss = new WebSocket.Server({ server: this.proxyServer });
      this.proxyWss.on('connection', (clientWs) => {
        const targetWs = new WebSocket(chromeBrowserWsUrl);
        const clientQueue: WebSocket.Data[] = [];
        let targetOpen = false;

        targetWs.on('open', () => {
          targetOpen = true;
          while (clientQueue.length > 0) {
            const q = clientQueue.shift();
            if (q) targetWs.send(q);
          }
        });

        clientWs.on('message', (msg) => {
          if (targetOpen && targetWs.readyState === WebSocket.OPEN) {
            targetWs.send(msg);
          } else {
            clientQueue.push(msg);
          }
        });
        targetWs.on('message', (msg) => {
          try {
            const data = JSON.parse(msg.toString());
            // Filter target Whale 1 dan Omnibox Popup agar Playwright hanya mengontrol Tab 2
            if (data.result?.targetInfos && Array.isArray(data.result.targetInfos)) {
              for (const info of data.result.targetInfos) {
                if (String(info.url).includes(WHALE_TAB_ADDRESS) || info.type === 'browser_ui') {
                  info.type = 'other';
                }
              }
              if (clientWs.readyState === WebSocket.OPEN) clientWs.send(JSON.stringify(data));
              return;
            }

            if (data.method === 'Target.attachedToTarget' || data.method === 'Target.targetCreated' || data.method === 'Target.targetInfoChanged') {
              const info = data.params?.targetInfo;
              if (info && (String(info.url).includes(WHALE_TAB_ADDRESS) || info.type === 'browser_ui')) {
                info.type = 'other'; // Masking menjadi other agar Playwright tidak mengirim Page.enable
                if (clientWs.readyState === WebSocket.OPEN) clientWs.send(JSON.stringify(data));
                return;
              }
            }
          } catch {}
          if (clientWs.readyState === WebSocket.OPEN) clientWs.send(msg);
        });
        clientWs.on('close', () => targetWs.close());
        targetWs.on('close', () => clientWs.close());
        clientWs.on('error', () => {});
        targetWs.on('error', () => {});
      });

      this.proxyServer.listen(this.proxyPort, () => {
        this.logActivity(`🛡️ [CDP ISOLATION PROXY] Port ${this.proxyPort} aktif. Memproteksi Tab 1 Whale & Omnibox.`);
        resolve();
      });
    });

    return `http://127.0.0.1:${this.proxyPort}`;
  }

  /**
   * Pastikan tidak ada target tab non-Whale yang hang/crash ("Aw, Snap!") di Chrome CDP.
   * Tab yang hang membuat Playwright chromium.connectOverCDP timeout terus-menerus.
   */
  private async healDeadCdpTabs(): Promise<void> {
    try {
      const WHALE_TAB_ADDRESS = '3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34';
      const listRes = await fetch(`${this.cdpEndpoint}/json/list`, { signal: AbortSignal.timeout(3000) });
      if (!listRes.ok) return;
      const targets = (await listRes.json()) as Array<{ id: string; type: string; url?: string; webSocketDebuggerUrl?: string }>;
      const candidatePages = targets.filter(
        (t) => t.type === 'page' && !String(t.url || '').includes(WHALE_TAB_ADDRESS)
      );

      let closedAny = false;
      for (const t of candidatePages) {
        if (!t.webSocketDebuggerUrl) continue;
        const alive = await new Promise<boolean>((resolve) => {
          let settled = false;
          const finish = (ok: boolean) => {
            if (settled) return;
            settled = true;
            try { ws.close(); } catch {}
            resolve(ok);
          };
          const ws = new WebSocket(t.webSocketDebuggerUrl!);
          const timer = setTimeout(() => finish(false), 2500);
          ws.once('open', () => {
            try {
              ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: '1+1', returnByValue: true } }));
            } catch {
              clearTimeout(timer);
              finish(false);
            }
          });
          ws.on('message', (raw) => {
            try {
              const msg = JSON.parse(raw.toString());
              if (msg.id === 1) {
                clearTimeout(timer);
                finish(Boolean(msg.result?.result?.value === 2));
              }
            } catch {}
          });
          ws.once('error', () => {
            clearTimeout(timer);
            finish(false);
          });
          ws.once('close', () => {
            clearTimeout(timer);
            finish(false);
          });
        });

        if (!alive) {
          this.logActivity(`🧹 [CDP SELF-HEAL] Menutup tab hang/crash (${t.id.slice(0, 8)}...: ${String(t.url || '').slice(0, 60)}) agar Playwright tidak timeout...`);
          await fetch(`${this.cdpEndpoint}/json/close/${t.id}`, { signal: AbortSignal.timeout(2000) }).catch(() => {});
          closedAny = true;
        }
      }

      // Pastikan ada minimal 1 tab ringan gmgn.ai jika semua tab non-Whale barusan ditutup
      if (closedAny) {
        await new Promise((r) => setTimeout(r, 500));
      }
      const afterRes = await fetch(`${this.cdpEndpoint}/json/list`, { signal: AbortSignal.timeout(3000) }).catch(() => null);
      if (afterRes && afterRes.ok) {
        const afterTargets = (await afterRes.json()) as Array<{ type: string; url?: string }>;
        const hasLiveNonWhale = afterTargets.some(
          (t) => t.type === 'page' && !String(t.url || '').includes(WHALE_TAB_ADDRESS)
        );
        if (!hasLiveNonWhale) {
          const leadWallet = this.settings.targetMmWallet || 'F393sG5z8sjAWMTehMnpPizNKfkTYMoieXuYQRwrXyUk';
          const leadUrl = `https://gmgn.ai/sol/address/${leadWallet}?chain=sol`;
          this.logActivity(`🆕 [CDP SELF-HEAL] Membuka Tab 2 bersih Tier 1 Lead (${leadUrl}) via CDP /json/new...`);
          await fetch(`${this.cdpEndpoint}/json/new?${encodeURIComponent(leadUrl)}`, { method: 'PUT', signal: AbortSignal.timeout(3000) }).catch(async () => {
            await fetch(`${this.cdpEndpoint}/json/new?${leadUrl}`, { signal: AbortSignal.timeout(3000) }).catch(() => {});
          });
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
    } catch {}
  }

  private async connectTab(): Promise<void> {
    if (this.isConnecting || !this.isRunning) return;
    this.isConnecting = true;
    try {
      if (this.cdp) {
        try { await this.cdp.detach(); } catch {}
        this.cdp = null;
      }
      if (this.browser) {
        try { await this.browser.close(); } catch {}
        this.browser = null;
        this.context = null;
        this.page = null;
      }

      await this.healDeadCdpTabs();
      const isolatedEndpoint = await this.ensureCdpIsolationProxy();
      this.browser = await chromium.connectOverCDP(isolatedEndpoint, { timeout: 10000 });
      const contexts = this.browser.contexts();
      this.context = contexts[0] || (await this.browser.newContext());

      const leadWallet = this.settings.targetMmWallet || 'F393sG5z8sjAWMTehMnpPizNKfkTYMoieXuYQRwrXyUk';
      const leadUrl = `https://gmgn.ai/sol/address/${leadWallet}?chain=sol`;
      const targetUrlPart = `/sol/address/${leadWallet}`;
      const pages = this.context.pages();
      let tab = pages.find((p) => p.url().includes(targetUrlPart));

      if (!tab) {
        const nonWhalePages = pages.filter((p) => !p.url().includes('3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34') && p.url().includes('gmgn.ai'));
        if (nonWhalePages.length > 0) {
          tab = nonWhalePages[0];
          this.logActivity(`Menggunakan tab GMGN eksisting: ${tab.url()}`);
          if (!tab.url().includes(leadWallet)) {
            this.logActivity(`Navigasi Tab 2 ke Tier 1 Lead Address: ${leadUrl}`);
            await tab.goto(leadUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
          }
        } else {
          this.logActivity(`Tab 2 untuk Tier 1 Lead ${leadWallet.slice(0, 8)}... belum ada. Membuka tab baru (${leadUrl})...`);
          tab = await this.context.newPage();
          await tab.goto(leadUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
        }
      } else {
        this.logActivity(`Menghubungkan ke Tab 2 eksisting: ${tab.url()}`);
      }

      this.page = tab;
      this.page.on('crash', () => {
        if (this.page !== tab) return;
        this.logActivity(`⚠️ [PAGE CRASH DETECTED] Tab 2 crash, membersihkan & reconnect ke Chrome...`);
        this.page = null;
        setTimeout(() => this.connectTab(), 1500);
      });
      this.page.on('close', () => {
        if (this.page !== tab) return;
        this.logActivity(`⚠️ [PAGE CLOSE DETECTED] Tab 2 tertutup, mereconnect ke Chrome...`);
        this.page = null;
        setTimeout(() => this.connectTab(), 1500);
      });
      this.liveAdapter.attachPageListeners(this.page);

      // Injeksi GMGN WebSocket hook
      await this.installGmgnWebSocketHook(this.page);

      // Hubungkan CDP Session
      this.cdp = await this.context.newCDPSession(this.page);
      this.attachCdpSocketFrames(this.cdp);
      await this.cdp.send('Network.enable');

      // Buka dedicated GMGN WebSocket di page context segera agar siap sebelum trigger masuk
      await this.ensureFlashGmgnWs();
      for (const mint of this.shadowRejectedWatches.keys()) await this.ensureTokenSubscribed(mint, true);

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
    } finally {
      this.isConnecting = false;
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
      const now = Date.now();
      const sess = await this.liveAdapter.detectWalletAndAuth(this.page);
      const effectiveWallet = sess.wallet || this.currentWallet || DEFAULT_SWAP_WALLET;
      if (effectiveWallet) {
        this.currentWallet = effectiveWallet;
        if (now - this.lastBalanceCheckAt >= 60000 || this.currentBalanceSol === null) {
          this.lastBalanceCheckAt = now;
          const bal = await this.liveAdapter.getWalletBalance(effectiveWallet);
          if (bal.balanceSol !== null) this.currentBalanceSol = bal.balanceSol;
          if (bal.solUsd && bal.solUsd > 0) {
            this.solPriceUsd = bal.solUsd;
          }
        }

        if (now - this.lastRentScanAt >= 180000) {
          this.lastRentScanAt = now;
          try {
            const scan = await scanEmptyTokenAccounts(undefined, effectiveWallet);
            this.reclaimableRentSol = scan.totalReclaimableSol || 0;
            this.emptyAccountsCount = scan.emptyCount || 0;
          } catch {}
        }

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

    // Auto-reload Tab 2 berkala setiap 90 menit HANYA saat benar-benar 0 posisi terbuka (cegah Chrome RAM leak / swap freeze)
    if (this.tabReloadTimer) clearInterval(this.tabReloadTimer);
    this.lastTabReloadAt = Date.now();
    this.tabReloadTimer = setInterval(async () => {
      const RELOAD_INTERVAL_MS = 90 * 60 * 1000;
      if (Date.now() - this.lastTabReloadAt < RELOAD_INTERVAL_MS) return;
      if (!this.isRunning || this.tabReloadInFlight || !this.page || this.page.isClosed()) return;

      const hasOpenLane = Object.values(this.lanes).some((l) => Boolean(l.openPosition));
      const hasDetached = this.detachedPositions.length > 0;
      const isClosing = this.closingLanes.size > 0 || this.closingDetachedKeys.size > 0;
      const inWsGate = this.wsPoolTrackers.size > 0;
      if (hasOpenLane || hasDetached || isClosing || inWsGate) {
        return; // Tunda sampai benar-benar 0 posisi terbuka & tidak sedang WS Gate
      }

      this.tabReloadInFlight = true;
      try {
        for (const m of [...this.shadowRejectedWatches.keys()]) {
          if (this.shadowRejectedWatches.get(m)?.rejectReason !== POST_EXIT_SHADOW) this.finalizeShadowRejectedWatch(m, 'TAB_RELOAD_GC');
        }
        this.logActivity(`♻️ [AUTO-RELOAD TAB 2] Memulai reload berkala Tab 2 (90m, 0 posisi terbuka) untuk membebaskan memori Chrome...`);
        await this.page.reload({ waitUntil: 'domcontentloaded', timeout: 25000 });
        this.subscribedMints.clear();
        this.lastTabReloadAt = Date.now();
        await this.ensureFlashGmgnWs();
        for (const mint of this.shadowRejectedWatches.keys()) await this.ensureTokenSubscribed(mint, true);
        this.logActivity(`✅ [AUTO-RELOAD TAB 2] Reload selesai & WebSocket GMGN tersambung kembali.`);
      } catch (err: any) {
        this.logActivity(`⚠️ [AUTO-RELOAD TAB 2] Gagal reload: ${err?.message || err}`);
        this.lastTabReloadAt = Date.now() - RELOAD_INTERVAL_MS + 5 * 60 * 1000; // coba lagi 5 menit lagi
      } finally {
        this.tabReloadInFlight = false;
      }
    }, 60000);
  }

  private async primeExistingAddTxs(): Promise<void> {
    if (!this.page || this.page.isClosed()) return;
    try {
      const dev = this.settings.targetDevWallet;
      const mm = this.settings.targetMmWallet || 'F393sG5z8sjAWMTehMnpPizNKfkTYMoieXuYQRwrXyUk';
      const res = await this.page.evaluate(async ({ d, m }) => {
        try {
          const [rDev, rMm] = await Promise.all([
            fetch(`https://gmgn.ai/vas/api/v1/wallet_activity/sol?wallet=${d}&type=add&type=remove&limit=10`).then(r => r.json()).catch(() => null),
            fetch(`https://gmgn.ai/vas/api/v1/wallet_activity/sol?wallet=${m}&type=buy&limit=10`).then(r => r.json()).catch(() => null)
          ]);
          return {
            devActs: rDev?.data?.activities || [],
            mmActs: rMm?.data?.activities || []
          };
        } catch {
          return null;
        }
      }, { d: dev, m: mm });

      for (const a of res?.devActs || []) {
        if (a.tx_hash) {
          if (a.event_type === 'add') {
            this.seenAddTxs.add(a.tx_hash);
            if (this.shadowRejectedWatches.size) this.observeShadowWalletEntry({ mint: a.token?.address, maker: dev,
              action: 'ADD', timestamp: a.timestamp, signature: a.tx_hash, source: 'GMGN_DEV_RESUME' });
          }
          if (a.event_type === 'remove') this.seenRemoveTxs.add(a.tx_hash);
        }
      }
      for (const a of res?.mmActs || []) {
        if (a.tx_hash) {
          this.seenAddTxs.add(a.tx_hash);
          if (this.shadowRejectedWatches.size) this.observeShadowWalletEntry({ mint: a.token?.address, maker: mm,
            action: 'BUY', timestamp: a.timestamp, signature: a.tx_hash, source: 'GMGN_LEAD_RESUME' });
        }
      }
      this.logActivity(`Primer: Mengabaikan ${this.seenAddTxs.size} tx Add & ${this.seenRemoveTxs.size} tx Remove masa lalu. Menunggu peluncuran token BARU...`);
    } catch {}
  }

  private async checkDevActivities(): Promise<void> {
    if (!this.page || this.page.isClosed() || this.devPollInFlight || this.tabReloadInFlight || this.closingLanes.size > 0 || this.closingDetachedKeys.size > 0) return;
    try {
      const dev = this.settings.targetDevWallet;
      const mm = this.settings.targetMmWallet || 'F393sG5z8sjAWMTehMnpPizNKfkTYMoieXuYQRwrXyUk';
      this.devPollInFlight = true;
      let res: any = null;
      try {
        res = await this.page.evaluate(async ({ d, m }) => {
          try {
            const [rDev, rMm] = await Promise.all([
              fetch(`https://gmgn.ai/vas/api/v1/wallet_activity/sol?wallet=${d}&type=add&type=remove&limit=6`).then(r => r.json()).catch(() => null),
              fetch(`https://gmgn.ai/vas/api/v1/wallet_activity/sol?wallet=${m}&type=buy&limit=6`).then(r => r.json()).catch(() => null)
            ]);
            return {
              devActs: rDev?.data?.activities || [],
              mmActs: rMm?.data?.activities || []
            };
          } catch {
            return null;
          }
        }, { d: dev, m: mm });
      } finally {
        this.devPollInFlight = false;
      }

      if (!res) return;

      // 1. Cek aktivitas Dev (Add pool & Remove liquidity)
      for (const a of res.devActs) {
        if (!a.tx_hash) continue;

        if (a.event_type === 'add' && !this.seenAddTxs.has(a.tx_hash)) {
          this.seenAddTxs.add(a.tx_hash);
          if (this.seenAddTxs.size > 500) {
            const first = this.seenAddTxs.values().next().value;
            if (first) this.seenAddTxs.delete(first);
          }
          this.observeShadowWalletEntry({ mint: a.token?.address, maker: dev, action: 'ADD',
            timestamp: a.timestamp, signature: a.tx_hash, source: 'GMGN_DEV_POLL' });
          void this.handleNewPoolDetected(a);
        } else if (a.event_type === 'remove' && !this.seenRemoveTxs.has(a.tx_hash)) {
          this.seenRemoveTxs.add(a.tx_hash);
          if (this.seenRemoveTxs.size > 500) {
            const first = this.seenRemoveTxs.values().next().value;
            if (first) this.seenRemoveTxs.delete(first);
          }
          const shadow = this.shadowRejectedWatches.get(a.token?.address);
          if (shadow) { shadow.lpRemovalObserved = true; this.persistShadowState(true); }
          // Dev menarik likuiditas: Trigger emergency cut di semua lane (termasuk posisi background/detached) yang masih menahan koin ini!
          for (const [laneId, lane] of Object.entries(this.lanes)) {
            if (lane.openPosition && a.token?.address === lane.openPosition.mint) {
              this.logActivity(`⚠️ [EARLY DEV REMOVE DETECTED] Likuiditas ditarik dev pada ${lane.name}! Exit darurat...`, laneId);
              await this.closeLanePosition(laneId, 'DEV_EARLY_REMOVE', 0, -100, -lane.openPosition.stakeSol);
            }
          }
          for (const dPos of [...this.detachedPositions]) {
            if (a.token?.address === dPos.mint) {
              this.logActivity(`⚠️ [EARLY DEV REMOVE DETECTED] Likuiditas ditarik dev pada posisi background ${dPos.symbol} (${dPos.laneId})! Exit darurat...`, dPos.laneId);
              await this.closeDetachedPosition(dPos, 'DEV_EARLY_REMOVE', 0, -100, -dPos.stakeSol);
            }
          }
        }
      }

      // 2. Cek aktivitas Lead MM (Buy snipe backup trigger - evaluasi keamanan murni memakai rasio LP on-chain, bukan nominal SOL mati)
      for (const a of res.mmActs) {
        if (!a.tx_hash || !a.token?.address) continue;
        if (!this.seenAddTxs.has(a.tx_hash)) {
          this.seenAddTxs.add(a.tx_hash);
          const mint = a.token.address;
          this.observeShadowWalletEntry({ mint, maker: mm, action: 'BUY',
            timestamp: a.timestamp, signature: a.tx_hash, source: 'GMGN_LEAD_POLL' });
          if (!this.enteredMints.has(mint)) {
            const quoteSol = Number(a.quote_amount || 0);
            if (quoteSol >= 20) {
              this.logActivity(`🌟 [GMGN LEAD MM SNIPE] Lead MM membeli token ${a.token.symbol} (${mint.slice(0, 8)}...) sebesar ${quoteSol} SOL!`);
              void this.handleNewPoolDetected({
                ...a,
                event_type: 'add',
                quote_amount: quoteSol,
                isLeadMmSnipe: true,
              });
            }
          }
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

    if (!mint || this.enteredMints.has(mint)) return;
    this.enteredMints.add(mint);

    this.logActivity(`🚨 [NEW POOL DETECTED] Token: ${symbol} (${mint.slice(0, 8)}...) | Injeksi/Trade: ${quoteSol} SOL | Delay: ${delaySec}s`);
    this.finalizeAllShadowWatchesOnNewToken(mint);

    // Guard 1: Sanity range SOL longgar (tidak mengunci angka mati Dev, penyaringan utama memakai rasio LP on-chain <= 64%)
    if (quoteSol > 0 && (quoteSol < 15.0 || quoteSol > 500.0)) {
      this.logActivity(`⏩ Diabaikan: Injeksi/Trade ${quoteSol} SOL di luar rentang wajar (15–500 SOL)`);
      return;
    }

    // Guard 2: Waktu keterlambatan maksimal + baca rasio LP on-chain asli secara paralel dari tx_hash
    const prelimGates = this.getEntryGateLimits(false);
    const [originInfo, txInfo] = await Promise.all([
      this.resolveTruePoolOrigin(mint, txTime * 1000, prelimGates.effectiveMaxDelaySec),
      activity.tx_hash ? this.extractTxLaunchInfo(activity.tx_hash).catch(() => null) : Promise.resolve(null),
    ]);
    const isPumpSwap = Boolean(txInfo?.isPumpSwap);
    const isModeBCandidate = !isPumpSwap && (txInfo ? txInfo.initLpPct >= 95 : false);
    const { fixedMaxDelaySec, effectiveMaxDelaySec } = this.getEntryGateLimits(isModeBCandidate);
    const { meta, poolCreatedAtMs, poolAgeSec, definiteTooOld } = originInfo;
    if (delaySec > effectiveMaxDelaySec || definiteTooOld || poolAgeSec > effectiveMaxDelaySec) {
      this.logActivity(`⏩ [POOL TOO OLD] Diabaikan: Umur pool ${poolAgeSec.toFixed(1)}s / delay ${delaySec}s (> batas ${effectiveMaxDelaySec}s).`);
      return;
    }
    const triggerLateForFixed = delaySec > fixedMaxDelaySec || poolAgeSec > fixedMaxDelaySec;

    const initLpPct = txInfo ? txInfo.initLpPct : 100;
    const initPostLeadMm = txInfo ? txInfo.initPostLeadMm : false;
    const lowLpThreshold = isPumpSwap ? 1.0 : 55.0;
    if (initLpPct <= lowLpThreshold) {
      const reason = `LOW_INIT_LP (${initLpPct.toFixed(1)}% <= ${lowLpThreshold.toFixed(1)}%)`;
      this.logActivity(`⛔ [LOW INIT LP REJECT] ${symbol} (${mint.slice(0, 8)}...) ditolak! Rasio Sisa LP Awal on-chain hanya ${initLpPct.toFixed(1)}% (<= ${lowLpThreshold.toFixed(1)}% batas aman rasio LP).`);
      this.startShadowRejectedWatch({ mint, symbol, poolCreatedAtMs, rejectReason: reason, initLpPct });
      return;
    }

    // Guard 3: Subscribe WebSocket di detik awal & jalankan WS Tick-by-Tick Gate
    const tracker: WsPoolTracker = {
      mint,
      poolCreatedAtMs,
      initLpPct,
      currentLpPct: initLpPct,
      initPostLeadMm,
      isPumpSwap,
      pumpSwapPoolAddress: txInfo?.pumpSwapPoolAddress,
      leadMmBuySol: activity.isLeadMmSnipe ? quoteSol : 0,
      buyCount: 0,
      sellCount: 0,
      addBuySol: 0,
      addSellSol: 0,
      uniqueBuyers: new Set<string>(),
      syndicateBundlers: new Set<string>(),
      seenHashes: new Set<string>(),
      removed: false,
    };
    this.wsPoolTrackers.set(mint, tracker);
    if (this.settings.dryRun) this.pumpSwapPaper?.track(tracker);
    await this.ensureTokenSubscribed(mint);

    try {
      const sec = await this.checkTokenSecurity(mint, poolCreatedAtMs, tracker);
      const rulesPassedAtMs = Date.now();
      const finalSym = meta.symbol !== 'SYNDICATE' ? meta.symbol : symbol;
      const finalName = meta.name !== 'Syndicate Token' ? meta.name : symbol;
      const poolMode: 'MODE_A' | 'MODE_B' =
        sec.resolvedPoolMode ?? ((!tracker.isPumpSwap && tracker.initLpPct >= 95 && tracker.currentLpPct >= 90 && poolAgeSec >= 15) ? 'MODE_B' : 'MODE_A');

      if (!sec.safe) {
        this.logActivity(`⛔ [PRE-ENTRY SECURITY REJECT] ${symbol}: ${sec.reason}`);
        this.startShadowRejectedWatch({ mint, symbol, poolCreatedAtMs, rejectReason: sec.reason || 'REJECTED', initLpPct: tracker.initLpPct, tracker });
        if (sec.staleDevOnly) {
          const staleTargets = this.resolveTargetLanes(poolMode, true, Boolean(sec.lateGateOnly) || triggerLateForFixed);
          if (staleTargets.length > 0) {
            this.logActivity(`🧪 [LANE ${staleTargets.join('+').toUpperCase()} A/B ENTRY] Lane 1–3 SKIP (stale Dev 100%), ${staleTargets.join('+')} masuk eksekusi (initLP=${tracker.initLpPct.toFixed(1)}%)!`, 'lane4');
            await this.executeParallelEntry(mint, finalSym, Math.round(poolAgeSec), sec.waitedSeconds, sec.classification, finalName, poolCreatedAtMs, poolMode, staleTargets, rulesPassedAtMs);
          }
        }
        return;
      }

      const isLateEntry = Boolean(sec.lateGateOnly) || triggerLateForFixed;
      const normalTargets = this.resolveTargetLanes(poolMode, false, isLateEntry);
      if (normalTargets.length === 0) {
        this.watchRejectedDevHoldingBand(mint, finalSym, 'POLICY_NO_LONGER_ELIGIBLE');
        this.logActivity(`⏸️ [ALL LANES SKIPPED] ${finalSym} (${mint.slice(0, 8)}... | ${poolMode}, late=${isLateEntry}) ditahan oleh Regime ${this.adaptivePolicy.regime}`, 'lane5');
        return;
      }
      await this.executeParallelEntry(mint, finalSym, Math.round(poolAgeSec), sec.waitedSeconds, sec.classification, finalName, poolCreatedAtMs, poolMode, normalTargets, rulesPassedAtMs);
    } finally {
      this.pumpSwapPaper?.untrack(mint);
      this.wsPoolTrackers.delete(mint);
    }
  }

  private adaptiveWaitBlockReason(audit: AdaptiveEntryWaitAudit, poolMode: 'MODE_A' | 'MODE_B',
    classification: string, comparisonOriginAtMs?: number): string | undefined {
    if (audit.phase === 'CANCELLED') return audit.reason || 'CANCELLED';
    const tracker = this.wsPoolTrackers.get(audit.mint);
    const originAtMs = comparisonOriginAtMs ?? tracker?.poolCreatedAtMs;
    const poolAgeSeconds = originAtMs ? (Date.now() - originAtMs) / 1000 : NaN;
    const gateSeconds = Math.max(35, Math.min(180, Number(this.adaptivePolicy.wsGateMaxPoolAgeSeconds) || 35));
    const maxPoolAgeSeconds = this.adaptivePolicy.maxPoolAgeSeconds;
    const factoryAgeReason = factoryEntryAgeBlockReason(readFactoryGuardConfig(this.dataDir),
      creatorForMint(this.dataDir, audit.mint, tracker?.creatorId || this.gmgnCreators.get(audit.mint)).creatorId, poolAgeSeconds);
    if (factoryAgeReason) return factoryAgeReason;
    const reason = adaptiveEntryBlockReason({
      running: this.isRunning,
      enabled: this.settings.enabled,
      eligible: this.isLane5Eligible(poolMode, classification.includes('NO-DEV-STALE')),
      browserReady: Boolean(this.page && !this.page.isClosed()),
      tracker,
      poolAgeSeconds,
      gateSeconds,
      maxPoolAgeSeconds,
    });
    if (reason && reason === poolEntryAgeBlockReason({ poolAgeSeconds, gateSeconds, maxPoolAgeSeconds })) {
      audit.ageAtRejection = { originAtMs,
        observedAgeSeconds: Number.isFinite(poolAgeSeconds) ? poolAgeSeconds : null, gateSeconds, maxPoolAgeSeconds };
    }
    if (reason) return reason;
    if (audit.d1Enabled && this.behaviorHistory.series(audit.mint, audit.symbol, Date.now()).prevSeriesOutcome === 'RUG_CEPAT') {
      return D1_REJECTION;
    }
    if (this.lanes.lane5.openPosition?.isRealBuy) return 'LANE_REAL_BUSY';
    for (const event of this.shadowActorEntries.values()) {
      if (shadowRotationMatches({ mint: audit.mint, originEntryAtMs: audit.rulesPassedAtMs }, event)) return `${event.role}_NEW_TOKEN_DURING_WAIT`;
    }
    return undefined;
  }

  private recordAdaptiveEntryWait(audit: AdaptiveEntryWaitAudit): void {
    this.behaviorHistory.observeD1Skip(audit);
    appendFileSync(join(this.dataDir, 'adaptive-entry-waits.jsonl'), JSON.stringify(audit) + '\n', 'utf8');
    if (audit.phase === 'CANCELLED') this.watchRejectedDevHoldingBand(audit.mint, audit.symbol, audit.reason || 'ENTRY_NOT_OPENED');
    if (['WAITING', 'ENTERED', 'CANCELLED'].includes(audit.phase || '')) {
      const age = audit.ageAtRejection;
      const rejectedAt = audit.phase === 'CANCELLED' && audit.cancelledFromPhase
        ? ` | tahap=${audit.cancelledFromPhase} (+${(((audit.recordedAtMs ?? Date.now()) - audit.rulesPassedAtMs) / 1000).toFixed(3)}s sejak sinyal)` : '';
      const limits = age ? ` | umur=${age.observedAgeSeconds?.toFixed(1) ?? '?'}s · gate=${age.gateSeconds}s · cap=${age.maxPoolAgeSeconds}s` : '';
      this.logActivity(`⏳ [ADAPTIVE ENTRY WAIT ${audit.phase}] ${audit.symbol} (${audit.mint.slice(0, 8)}) | sinyal=${new Date(audit.rulesPassedAtMs).toISOString()} | tunda=${audit.delayMs / 1000}s${audit.signalToEntryMs !== undefined ? ` | sinyal→entry=${(audit.signalToEntryMs / 1000).toFixed(3)}s` : ''}${audit.reason ? ` | ${audit.reason}` : ''}${rejectedAt}${limits}`, 'lane5');
    }
    this.persistMultiLaneState();
  }

  private watchRejectedDevHoldingBand(mint: string, symbol: string, reason: string): void {
    const tracker = this.wsPoolTrackers.get(mint);
    if (!tracker?.devHoldingBand) return;
    this.startShadowRejectedWatch({ mint, symbol, poolCreatedAtMs: tracker.poolCreatedAtMs,
      rejectReason: reason, initLpPct: tracker.initLpPct, tracker });
  }

  private recordAdaptivePaper(event: object): void {
    try {
      const file = 'scenario' in event && event.scenario === 'PUMPSWAP_POOL_AGE'
        ? 'adaptive-pool-age-paper.jsonl' : 'adaptive-paper-comparison.jsonl';
      appendFileSync(join(this.dataDir, file), JSON.stringify(event) + '\n', 'utf8');
    } catch {}
  }

  private async revalidateAdaptiveEntry(mint: string, classification: string): Promise<string | undefined> {
    const tracker = this.wsPoolTrackers.get(mint);
    if (!tracker) return 'WS_TRACKER_UNAVAILABLE';
    const security = await this.checkTokenSecurityOnce(mint, tracker);
    if (!security.safe) return security.reason || 'SECURITY_RECHECK_FAILED';
    if (tracker.addBuySol >= 8 && tracker.uniqueBuyers.size >= 18 && tracker.addBuySol - tracker.addSellSol >= 3) return;
    // GMGN can lag on migrations even after the original graduation gate passed.
    if (classification.includes('PUMPSWAP MIGRATED') && (await this.fetchLivePumpSwapStats(mint))?.live) return;
    return 'BUNDLER_WAVE_NO_LONGER_CONFIRMED';
  }

  private loadPumpSwapPoolBirth(pool: string) {
    return readPumpSwapPoolBirth(getSolanaRpcUrl(), pool);
  }

  private async comparePumpSwapPoolAge(control: AdaptiveEntryWaitAudit, poolMode: 'MODE_A' | 'MODE_B',
    classification: string): Promise<void> {
    const paper = this.pumpSwapPaper;
    const oldAge = control.ageAtRejection;
    if (!this.isRunning || !this.settings.dryRun || !paper || !oldAge ||
        !['ADAPTIVE_POOL_AGE_CAP', 'WS_GATE_AGE_LIMIT'].includes(control.reason || '')) return;

    const { mint, symbol, rulesPassedAtMs, delayMs } = control;
    const tracker = this.wsPoolTrackers.get(mint);
    const pool = tracker?.pumpSwapPoolAddress;
    const audit: AdaptiveEntryWaitAudit = {
      id: `${control.id}:pool-age`, mint, symbol, rulesPassedAtMs, delayMs, scenario: 'PUMPSWAP_POOL_AGE', d1Enabled: control.d1Enabled,
    };
    const context = { controlId: control.id, controlReason: control.reason,
      controlAgeAtRejection: oldAge, controlRecordedAtMs: control.recordedAtMs, pool };
    const unavailable = (reason: string) => this.recordAdaptivePaper({
      ...audit, ...context, phase: 'POOL_CLOCK_UNAVAILABLE', reason, recordedAtMs: Date.now(),
    });
    if (!tracker || !pool) return unavailable('NO_KNOWN_PUMPSWAP_POOL');

    let birth;
    try {
      birth = await this.loadPumpSwapPoolBirth(pool);
    } catch {
      return unavailable('POOL_BIRTH_RPC_ERROR');
    }
    if (!birth || birth.createdAtMs > rulesPassedAtMs) return unavailable('POOL_CREATE_NOT_VERIFIED');
    if (birth.createdAtMs <= (oldAge.originAtMs ?? tracker.poolCreatedAtMs)) return unavailable('SAME_OR_OLDER_POOL_CLOCK');

    const check = () => {
      if (!this.settings.dryRun) return 'PAPER_MODE_DISABLED';
      if (this.wsPoolTrackers.get(mint)?.pumpSwapPoolAddress !== pool) return 'POOL_CHANGED';
      return this.adaptiveWaitBlockReason(audit, poolMode, classification, birth.createdAtMs);
    };
    await runAdaptiveEntryWait({
      audit, check,
      record: (event: AdaptiveEntryWaitAudit) => this.recordAdaptivePaper({ ...event, ...context,
        actualPoolCreatedAtMs: birth.createdAtMs, createPoolSignature: birth.signature }),
      revalidate: () => this.revalidateAdaptiveEntry(mint, classification),
      enter: async () => {
        const entryAtMs = await paper.enter({
          audit, check, tracker: { ...tracker, poolCreatedAtMs: birth.createdAtMs },
          stakeUsd: (this.settings.stakeUsd || 5) * (tracker.devHoldingBand?.stakeFactor ?? 1) *
            seriesStakeFactor(this.dataDir, this.behaviorHistory.series(mint, symbol, Date.now()).seriesPos),
          guard: assignEntryGuard(structuredClone(this.guardStore.state),
            { mint, symbol, entryTime: Date.now() }, this.guardStore.config),
          priorityFeeSol: this.settings.priorityFeeSol,
        });
        if (!entryAtMs) return false;
        audit.enteredAtMs = entryAtMs;
        audit.signalToEntryMs = entryAtMs - rulesPassedAtMs;
        return true;
      },
    });
  }

  private async armDumpRecovery(pos: FlashPosition, quoteAtMs: number): Promise<void> {
    if (!this.page || this.page.isClosed()) return;
    try {
      const chart = await this.page.evaluate(async (mint) => {
        const url = '/api/v1/token_mcap_candles/sol/' + encodeURIComponent(mint) + '?resolution=1s&limit=180';
        const res = await fetch(url, { credentials: 'include', signal: AbortSignal.timeout(2000) });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return (await res.json())?.data;
      }, pos.mint);
      const recovery = dumpRecoveryForEntry(chart?.list, quoteAtMs, pos.entryPriceUsd);
      if (!recovery || !this.isRunning || !this.settings.dryRun || !this.isOpenRecoveryPosition(pos)) return;

      pos.adaptiveDumpRecovery = { ...recovery, chartPool: chart?._debug_tpool?.pool_address };
      this.logActivity(`🛡️ [${DUMP_RECOVERY_EXIT} ARMED] ${pos.symbol} (${pos.mint.slice(0, 8)}) | Drop ${recovery.dropPercent.toFixed(1)}% | Target $${recovery.targetPriceUsd.toPrecision(6)}`, 'lane5');
      this.persistMultiLaneState();
    } catch {
      this.logActivity(`⚠️ [${DUMP_RECOVERY_EXIT} CHART UNAVAILABLE] ${pos.symbol} (${pos.mint.slice(0, 8)})`, 'lane5');
    }
  }

  private isOpenRecoveryPosition(pos: FlashPosition): boolean {
    return (this.lanes.lane5.openPosition === pos && !this.closingLanes.has('lane5')) ||
      (this.detachedPositions.includes(pos) && !this.closingDetachedKeys.has(`lane5:${pos.mint}`));
  }

  private async executeParallelEntry(
    mint: string,
    symbol: string,
    delaySec: number,
    waitedSeconds: number = 0,
    classification: string = '⚡ INSTANT (0s)',
    tokenName?: string,
    poolCreatedAtMs?: number,
    poolMode: 'MODE_A' | 'MODE_B' = 'MODE_B',
    targetLaneIds: Array<'lane1' | 'lane2' | 'lane3' | 'lane4' | 'lane5'> = ['lane1', 'lane2', 'lane3', 'lane4', 'lane5'],
    rulesPassedAtMs: number = Date.now(),
    allowRealOrder: boolean = true
  ): Promise<void> {
    // Capture the signal before either branch performs a quote. Fixed lanes
    // continue immediately; both branches retain the WS tracker until finished.
    if (this.wsPoolTrackers.get(mint)?.devHoldingBand) {
      targetLaneIds = targetLaneIds.filter(id => id === 'lane5');
      if (!targetLaneIds.length) {
        this.watchRejectedDevHoldingBand(mint, symbol, 'POLICY_NO_LONGER_ELIGIBLE');
        return;
      }
    }
    const fixed = targetLaneIds.filter(id => id !== 'lane5');
    const tasks: Promise<any>[] = [];
    if (targetLaneIds.includes('lane5') && !this.pendingAdaptiveEntries.has(mint)) {
      const audit: AdaptiveEntryWaitAudit = { id: `${mint}:${rulesPassedAtMs}`, mint, symbol,
        rulesPassedAtMs, delayMs: ADAPTIVE_ENTRY_WAIT_MS, routeAuditVersion: 1, d1Enabled: d1Enabled(this.dataDir) };
      this.pendingAdaptiveEntries.set(mint, audit);
      const check = () => this.adaptiveWaitBlockReason(audit, poolMode, classification);
      tasks.push(runAdaptiveEntryWait({
        audit, check,
        record: (event: AdaptiveEntryWaitAudit) => this.recordAdaptiveEntryWait(event),
        revalidate: () => this.revalidateAdaptiveEntry(mint, classification),
        enter: async (_wait: AdaptiveEntryWaitAudit, emit: (phase: string, reason?: string) => void) => {
          const directTracker = this.wsPoolTrackers.get(mint);
          const comparison = this.settings.dryRun && this.pumpSwapPaper
            ? this.pumpSwapPaper.enter({
              audit, tracker: directTracker, check,
              stakeUsd: (this.settings.stakeUsd || 5) * (directTracker?.devHoldingBand?.stakeFactor ?? 1) *
                seriesStakeFactor(this.dataDir, this.behaviorHistory.series(mint, symbol, Date.now()).seriesPos),
              guard: assignEntryGuard(structuredClone(this.guardStore.state),
                { mint, symbol, entryTime: Date.now() }, this.guardStore.config),
              priorityFeeSol: this.settings.priorityFeeSol,
            })
            : Promise.resolve();
          const gmgn = this.executeQuotedEntry(mint, symbol, delaySec, waitedSeconds,
            `${classification} · ADAPTIVE WAIT 10s`, tokenName, poolCreatedAtMs, poolMode,
            ['lane5'], audit, emit,
            // ALL_REAL already uses one physical buy, owned by the first fixed
            // lane. Never submit a second physical order for its paper comparison.
            allowRealOrder && !(fixed.length > 0 && this.settings.activeRealLane === 'ALL_REAL'));
          const [gmgnResult] = await Promise.allSettled([gmgn, comparison]);
          if (gmgnResult.status === 'rejected') throw gmgnResult.reason;
          return audit.enteredAtMs !== undefined;
        },
      }).then(() => this.comparePumpSwapPoolAge(audit, poolMode, classification))
        .finally(() => {
          this.pendingAdaptiveEntries.delete(mint);
          this.persistMultiLaneState();
        }));
    }
    if (fixed.length) tasks.push(this.executeQuotedEntry(mint, symbol, delaySec, waitedSeconds,
      classification, tokenName, poolCreatedAtMs, poolMode, fixed, undefined, undefined, allowRealOrder));
    const results = await Promise.allSettled(tasks);
    for (const result of results) {
      if (result.status === 'rejected') this.logActivity(`❌ [ENTRY ERROR] ${mint.slice(0, 8)}: ${result.reason?.message || result.reason}`);
    }
  }

  private async executeQuotedEntry(
    mint: string,
    symbol: string,
    delaySec: number,
    waitedSeconds: number = 0,
    classification: string = '⚡ INSTANT (0s)',
    tokenName?: string,
    poolCreatedAtMs?: number,
    poolMode: 'MODE_A' | 'MODE_B' = 'MODE_B',
    targetLaneIds: Array<'lane1' | 'lane2' | 'lane3' | 'lane4' | 'lane5'> = ['lane1', 'lane2', 'lane3', 'lane4', 'lane5'],
    adaptiveWait?: AdaptiveEntryWaitAudit,
    emitWait?: (phase: string, reason?: string) => void,
    allowRealOrder: boolean = true,
    reentryAttempt?: ReentryAttempt
  ): Promise<void> {
    if (!this.enteredMints.has(mint)) {
      this.enteredMints.add(mint);
    }
    const wallet = this.currentWallet || DEFAULT_SWAP_WALLET;
    const entryTracker = reentryAttempt?.tracker ?? this.wsPoolTrackers.get(mint);
    const devHoldingBand = targetLaneIds.length === 1 && targetLaneIds[0] === 'lane5'
      ? entryTracker?.devHoldingBand : undefined;
    const factoryConfig = targetLaneIds.length === 1 && targetLaneIds[0] === 'lane5'
      ? readFactoryGuardConfig(this.dataDir) : null;
    const entryCreator = () => creatorForMint(this.dataDir, mint,
      (entryTracker?.mint === mint ? entryTracker.creatorId : undefined) || this.gmgnCreators.get(mint));
    let resolvedCreator = entryCreator();
    let factoryVenueProgram: string | null = null;
    const reentry = reentryAttempt?.candidate;
    const reentryFields = reentry ? { entryClass: `REENTRY_${reentry.number}`,
      parentExitReason: reentry.parentExitReason, parentPnl: reentry.parentPnl } : {};
    // Freeze the series decision before quoting so stake and recorded ordinal agree.
    const entrySeries = targetLaneIds.length === 1 && targetLaneIds[0] === 'lane5'
      ? this.behaviorHistory.series(mint, symbol, Date.now()) : undefined;
    const appliedSeriesStakeFactor = seriesStakeFactor(this.dataDir, entrySeries?.seriesPos, !!reentry);
    const stakeUsd = (this.settings.stakeUsd || 5.0) * (devHoldingBand?.stakeFactor ?? 1) *
      (reentry?.config.stakeFactor ?? 1) * appliedSeriesStakeFactor;
    const stakeSol = Number((stakeUsd / (this.solPriceUsd > 0 ? this.solPriceUsd : 140.0)).toFixed(5));

    this.logActivity(`⚡ [PARALLEL ENTRY] Meminta kuotasi swap BUY AMM untuk ${targetLaneIds.join(', ')}... [Tipe: ${classification}]`);
    this.logActivity(`   Token: ${symbol} | Mint: ${mint} | Modal: $${stakeUsd.toFixed(2)} USD (${stakeSol} SOL)`);

    if (!this.page || this.page.isClosed()) {
      this.logActivity(`❌ Browser context tidak tersedia untuk eksekusi swap.`);
      return;
    }

    const preferredPairAddress = entryTracker?.pumpSwapPoolAddress;
    const checkEntry = () => reentryAttempt ? this.reentryWaitBlockReason(reentryAttempt)
      : this.adaptiveWaitBlockReason(adaptiveWait!, poolMode, classification);
    if (adaptiveWait) {
      const reason = checkEntry();
      if (reason) { adaptiveWait.reason = reason; return; }
    }
    const requestBuyRoute = async () => {
      if (adaptiveWait) {
        adaptiveWait.quoteRequestedAtMs = Date.now();
        adaptiveWait.firstQuoteRequestedAtMs ??= adaptiveWait.quoteRequestedAtMs;
        adaptiveWait.quoteAttempts = (adaptiveWait.quoteAttempts || 0) + 1;
        adaptiveWait.quoteReceivedAtMs = undefined;
        adaptiveWait.lastQuoteRoute = undefined;
        adaptiveWait.lastQuotePriceUsd = undefined;
        emitWait?.('QUOTE_REQUESTED');
      }
      const route = await getBrowserBuySwapRoute(this.page!, mint, wallet, stakeUsd,
        this.solPriceUsd, this.settings.buySlippagePercent, 3, preferredPairAddress);
      if (adaptiveWait) {
        adaptiveWait.quoteReceivedAtMs = Date.now();
        adaptiveWait.firstQuoteReceivedAtMs ??= adaptiveWait.quoteReceivedAtMs;
        adaptiveWait.lastQuoteRoute = describeSwapRoute(route, 'BUY', mint);
        adaptiveWait.lastQuotePriceUsd = route.impliedPriceUsd ?? null;
        if (adaptiveWait.lastQuoteRoute.usable && !wrongBuyPool(route)) {
          adaptiveWait.firstValidQuoteAtMs ??= adaptiveWait.quoteReceivedAtMs;
        }
        emitWait?.('QUOTE_RECEIVED');
      }
      return route;
    };
    const wrongBuyPool = (route: Awaited<ReturnType<typeof getBrowserBuySwapRoute>>) => {
      if (!route.ok || !route.quote) return false;
      const actual = describeSwapRoute(route, 'BUY', mint);
      if (preferredPairAddress) return !matchesRequestedPool(actual, preferredPairAddress);
      // Retain the existing anti-decoy rule when no specific PumpSwap pool is known.
      return [actual.exchange, ...actual.hops.map(hop => hop.dex)]
        .some(dex => String(dex || '').toLowerCase().includes('meteora'));
    };
    const checkFactoryRoute = async (route: Awaited<ReturnType<typeof getBrowserBuySwapRoute>>) => {
      resolvedCreator = entryCreator(); // Include enrichment that completed while quoting.
      if (!isFactoryCreator(factoryConfig, resolvedCreator.creatorId)) return;
      const age = () => (Date.now() - (poolCreatedAtMs ?? entryTracker?.poolCreatedAtMs ?? Date.now())) / 1000;
      const ageReason = factoryEntryAgeBlockReason(factoryConfig, resolvedCreator.creatorId, age(), !!reentry);
      if (ageReason) return ageReason;
      if (reentry || !factoryConfig.starterSkipEnabled || age() > factoryConfig.starterSkipMaxPoolAgeSeconds) return;
      const actual = describeSwapRoute(route, 'BUY', mint);
      if (!route.ok || !actual.usable) return; // Existing quote failure path handles this.
      // A decoy route is not the intended entry pool. Let the existing pool
      // mismatch retry recover before applying the factory starter decision.
      if (preferredPairAddress && !matchesRequestedPool(actual, preferredPairAddress)) return;
      // A quote's single AMM account is authoritative for the pool being bought.
      // Multi-hop/missing accounts cannot establish a reliable starter venue.
      factoryVenueProgram = actual.pools.length === 1
        ? await this.factoryVenueResolver.resolve(mint, actual.pools[0]) : null;
      if (!factoryVenueProgram) return 'FACTORY_VENUE_UNAVAILABLE';
      if (factoryStarterSkip(factoryConfig, resolvedCreator.creatorId, factoryVenueProgram, age(), !!reentry)) {
        return 'FACTORY_STARTER_SKIP';
      }
    };
    const rejectFactoryRoute = async (route: Awaited<ReturnType<typeof getBrowserBuySwapRoute>>) => {
      const reason = await checkFactoryRoute(route);
      if (!reason) return false;
      if (adaptiveWait) adaptiveWait.reason = reason;
      this.logActivity(`⛔ [${reason}] ${symbol} (${mint.slice(0, 8)})`, 'lane5');
      this.startShadowRejectedWatch({ mint, symbol,
        poolCreatedAtMs: poolCreatedAtMs ?? entryTracker?.poolCreatedAtMs ?? Date.now(),
        rejectReason: reason, initLpPct: entryTracker?.initLpPct ?? 0, tracker: entryTracker });
      return true;
    };
    let buyRoute = await requestBuyRoute();
    if (await rejectFactoryRoute(buyRoute)) return;

    for (
      let decoyRetry = 0;
      decoyRetry < 8 && wrongBuyPool(buyRoute);
      decoyRetry++
    ) {
      if (this.wsPoolTrackers.get(mint)?.removed) {
        this.logActivity(`⛔ [DECOY POOL GUARD] ${mint.slice(0, 8)} pool sudah RUG saat menunggu indeks PumpSwap — batal entry.`);
        return;
      }
      if (decoyRetry === 0) {
        this.logActivity(
          `⏳ [DECOY POOL GUARD] ${mint.slice(0, 8)} rute awal GMGN masih ke ${buyRoute.quote?.exchange}; menunggu indeks PumpSwap ${preferredPairAddress ? preferredPairAddress.slice(0, 8) : 'AUTO'} (maks 8x/2.5s)...`
        );
      }
      await new Promise((r) => setTimeout(r, 2500));
      if (adaptiveWait) {
        const reason = checkEntry();
        if (reason) { adaptiveWait.reason = reason; return; }
      }
      buyRoute = await requestBuyRoute();
      if (await rejectFactoryRoute(buyRoute)) return;
    }

    if (wrongBuyPool(buyRoute)) {
      if (adaptiveWait) adaptiveWait.reason = 'DECOY_POOL_MISMATCH';
      this.logActivity(
        `⛔ [DECOY POOL GUARD] ${mint.slice(0, 8)} rute beli masih diarahkan ke ${buyRoute.quote?.exchange} setelah 8x retry (anti-decoy markup) — batal entry`
      );
      const tracker = this.wsPoolTrackers.get(mint);
      this.startShadowRejectedWatch({
        mint,
        symbol,
        poolCreatedAtMs: poolCreatedAtMs ?? tracker?.poolCreatedAtMs ?? Date.now(),
        rejectReason: `DECOY_POOL_MISMATCH (${buyRoute.quote?.exchange} vs ${preferredPairAddress ? preferredPairAddress.slice(0, 8) : 'PumpSwap'})`,
        initLpPct: tracker?.initLpPct ?? 0,
        tracker,
      });
      return;
    }

    const actualBuyRoute = describeSwapRoute(buyRoute, 'BUY', mint);
    if (!buyRoute.ok || !buyRoute.quote || !actualBuyRoute.usable) {
      if (adaptiveWait) adaptiveWait.reason = `BUY_QUOTE_FAILED: ${buyRoute.error || 'NO_ROUTE'}`;
      this.logActivity(`❌ [BUY QUOTE FAILED] Gagal mendapatkan kuotasi beli AMM: ${buyRoute.error || 'Unknown error'}`);
      return;
    }

    const decimals = buyRoute.quote.outDecimals ?? 6;
    const rawBaseUnits = buyRoute.quote.outAmount || '0';
    const tokenAmount = Number(rawBaseUnits) / 10 ** decimals;
    const entryPriceUsd = buyRoute.impliedPriceUsd || (stakeUsd / (tokenAmount > 0 ? tokenAmount : 1));
    const entryPriceSol = stakeSol / (tokenAmount > 0 ? tokenAmount : 1);

    if (adaptiveWait) {
      if (await rejectFactoryRoute(buyRoute)) return;
      const tracker = entryTracker;
      const factoryReason = factoryEntryAgeBlockReason(factoryConfig, resolvedCreator.creatorId,
        (Date.now() - (poolCreatedAtMs ?? tracker?.poolCreatedAtMs ?? Date.now())) / 1000, !!reentry);
      if (factoryReason) { adaptiveWait.reason = factoryReason; return; }
      const reason = checkEntry() || (reentryAttempt && this.reentryWaitBlockReason(reentryAttempt, entryPriceUsd)) ||
        (!reentryAttempt && !classification.includes('PUMPSWAP MIGRATED') && tracker &&
          (tracker.addBuySol < 8 || tracker.uniqueBuyers.size < 18 || tracker.addBuySol - tracker.addSellSol < 3)
          ? 'BUNDLER_WAVE_NO_LONGER_CONFIRMED' : undefined);
      if (reason) { adaptiveWait.reason = reason; return; }
      if (!(Number.isFinite(tokenAmount) && tokenAmount > 0 && Number.isFinite(entryPriceUsd) && entryPriceUsd > 0)) {
        adaptiveWait.reason = 'INVALID_BUY_QUOTE';
        return;
      }
    }

    this.logActivity(`✅ [BUY QUOTE SUCCESS] Diterima ${tokenAmount.toLocaleString()} tokens | Price: $${entryPriceUsd.toFixed(8)} | Exchange: ${buyRoute.quote.exchange || 'AMM'} | Latency: ${buyRoute.latencyMs}ms`);

    // Buka posisi secara PARALEL di target lanes (Lane 1-4 atau khusus Lane 4 A/B)
    const openedPositions: FlashPosition[] = [];
    for (const laneId of targetLaneIds) {
      const def = LANES[laneId];
      const lane = this.lanes[laneId];

      // Proteksi Real Position: Jika lane ini sedang memegang posisi riil yang belum selesai, jangan dioverride!
      if (lane.openPosition && lane.openPosition.isRealBuy) {
        this.logActivity(`⏳ [LANE REAL BUSY] ${def.name} masih memegang posisi riil ${lane.openPosition.symbol}. Menolak over-ride agar posisi riil selesai sesuai durasi.`);
        continue;
      }

      if (lane.openPosition) {
        // Jangan pernah membunuh posisi dengan 0% palsu saat token baru datang!
        // Pindahkan ke detachedPositions agar tetap menyelesaikan durasi penuhnya & dievaluasi kuotasi AMM real (termasuk -100% jika rugpull).
        const displaced = lane.openPosition;
        this.detachedPositions.push(displaced);
        lane.openPosition = null;
        this.logActivity(`↪️ [${def.name}] Melanjutkan pantauan posisi ${displaced.symbol} (${displaced.mint.slice(0, 6)}...) di background hingga durasi ${def.hardTimeoutSeconds}s penuh.`);
      }

      const openedAtMs = Date.now();
      const entryPolicy = laneId === 'lane5' ? captureTradePolicy(this.adaptivePolicy, openedAtMs) : undefined;
      const adaptiveGuard = laneId === 'lane5'
        ? this.guardStore.enter({ mint, symbol, entryTime: openedAtMs, ...reentryFields }) : undefined;
      const behaviorState = entryPolicy ? {
        ...this.behaviorHistory.snapshot(mint, symbol, openedAtMs,
          resolvedCreator),
        ...entrySeries,
        ...factoryPositionState(factoryConfig, resolvedCreator.creatorId, {
          policyCap: this.adaptivePolicy.maxPoolAgeSeconds,
          reentryCap: reentry ? reentry.config.maxPoolAgeSeconds ?? this.adaptivePolicy.maxPoolAgeSeconds : undefined,
          entryTime: openedAtMs, poolCreatedAtMs: poolCreatedAtMs ?? entryTracker?.poolCreatedAtMs ?? openedAtMs, devHoldingBand,
        }),
        ...(isFactoryCreator(factoryConfig, resolvedCreator.creatorId) ? { factoryVenueProgram } : {}),
        seriesStakeFactor: appliedSeriesStakeFactor,
        selectedClass: devHoldingBand ? DEV_HOLDING_BAND : reentryFields.entryClass || 'CURRENT_POLICY',
        ...(devHoldingBand ? { entryClass: DEV_HOLDING_BAND, devHoldingPct: devHoldingBand.devHoldingPct } : {}),
        ...reentryFields,
        ...(reentry ? { reentryPoolAgeCapSeconds: reentry.config.maxPoolAgeSeconds ?? this.adaptivePolicy.maxPoolAgeSeconds } : {}),
        effectiveParams: { regime: this.adaptivePolicy.regime, tpPercent: def.tpPercent,
          trailingTriggerPercent: def.trailingTriggerPercent, trailingDistancePercent: def.trailingDistancePercent,
          stopLossPercent: def.stopLossPercent, hardTimeoutSeconds: positionHoldSeconds(def.hardTimeoutSeconds, { adaptiveGuard, devHoldingBand }),
          maxPoolAgeSeconds: this.adaptivePolicy.maxPoolAgeSeconds, stakeUsd,
          wsGateMaxPoolAgeSeconds: Math.max(35, Math.min(180, Number(this.adaptivePolicy.wsGateMaxPoolAgeSeconds) || 35)) },
      } : undefined;
      if (behaviorState?.factoryPool) behaviorState.effectiveParams.maxPoolAgeSeconds = behaviorState.factoryExitCapSeconds;
      if (adaptiveWait) {
        adaptiveWait.enteredAtMs = openedAtMs;
        adaptiveWait.signalToEntryMs = openedAtMs - adaptiveWait.rulesPassedAtMs;
        emitWait?.('ENTERED');
      }
      lane.openPosition = {
        laneId,
        mint,
        symbol,
        tokenName: tokenName || symbol,
        poolAddress: actualBuyRoute.pools.length === 1 ? actualBuyRoute.pools[0] : undefined,
        poolCreatedAtMs: poolCreatedAtMs || Date.now(),
        entryTime: openedAtMs,
        entryPriceSol,
        entryPriceUsd,
        stakeUsd,
        stakeSol,
        tokenAmount,
        rawBaseUnits,
        decimals,
        wallet,
        peakPriceUsd: entryPriceUsd,
        peakPnlPercent: 0,
        currentPriceUsd: entryPriceUsd,
        currentPnlPercent: 0,
        unrealizedPnlUsd: 0,
        lastQuoteTime: Date.now(),
        routeData: buyRoute.routeData,
        priceSnapshots: [{ sec: 0, priceUsd: entryPriceUsd, pnlPct: 0, source: 'AMM' }],
        lastSnapshotSec: 0,
        distributionWaitSeconds: waitedSeconds,
        entryClassification: classification,
        poolMode,
        ...(devHoldingBand ? { entryClass: DEV_HOLDING_BAND, devHoldingPct: devHoldingBand.devHoldingPct, devHoldingBand: { ...devHoldingBand } } : {}),
        ...reentryFields,
        ...(allowRealOrder ? {} : { allowRealOrder: false }),
        ...(behaviorState ? { behaviorState, shapeSoFar: { 10: null, 30: null, 60: null } } : {}),
        ...(adaptiveGuard ? { adaptiveGuard } : {}),
        ...(adaptiveWait ? { adaptiveEntryWait: { ...adaptiveWait } } : {}),
        ...(entryPolicy ? { adaptivePolicyEntry: entryPolicy, adaptivePolicyTimeline: [entryPolicy] } : {}),
      };
      if (behaviorState) this.behaviorHistory.observe(lane.openPosition);
      if (laneId === 'lane5') this.reentryHistory.observe(lane.openPosition);
      if (reentryAttempt) {
        reentryAttempt.watch.reentry = null;
        this.persistShadowState(true);
      }
      if (devHoldingBand) {
        this.logActivity(`🧪 [${DEV_HOLDING_BAND}] ${symbol} | Dev ${devHoldingBand.devHoldingPct.toFixed(1)}% | Stake x${devHoldingBand.stakeFactor} | Hold maks ${positionHoldSeconds(def.hardTimeoutSeconds, lane.openPosition)}s`, laneId);
      }
      openedPositions.push(lane.openPosition);
      this.actuallyTradedMints.add(mint);
      this.retriggerableDevMints.delete(mint);
      if (laneId === 'lane5' && adaptiveGuard?.enabled) {
        this.logActivity(`🛡️ [ADAPTIVE ENTRY GUARD] ${symbol} (${mint.slice(0,8)}) | First=${adaptiveGuard.firstSymbol} | PostRug=${adaptiveGuard.postRug} | Hold efektif=${positionHoldSeconds(def.hardTimeoutSeconds, lane.openPosition)}s`, laneId);
      }
      lane.investedCash = stakeUsd;
      lane.availableCash = Math.max(0, lane.availableCash - stakeUsd);

      this.logActivity(`🎯 [${def.name}] Posisi Terbuka: ${symbol} | Modal: $${stakeUsd.toFixed(2)} | TP: +${def.tpPercent}% | Entry: ${classification}`, laneId);
    }

    // Simulasi Price 2 ($5.00) via Router Swap AMM asli di background (0ms latency impact ke Price 1, tanpa auto-buy on-chain)
    const simStakeUsd = 5.0;
    if (Math.abs(simStakeUsd - stakeUsd) > 0.01 && this.page && !this.page.isClosed()) {
      void (async () => {
        try {
          const simBuyRoute = await getBrowserBuySwapRoute(
            this.page!,
            mint,
            wallet,
            simStakeUsd,
            this.solPriceUsd,
            this.settings.buySlippagePercent,
            2
          );
          if (simBuyRoute.ok && simBuyRoute.quote) {
            const simRaw = simBuyRoute.quote.outAmount || '0';
            const simTokens = Number(simRaw) / 10 ** decimals;
            const simEntryUsd = simBuyRoute.impliedPriceUsd || (simStakeUsd / (simTokens > 0 ? simTokens : 1));
            for (const pos of openedPositions) {
              pos.simStakeUsd = simStakeUsd;
              pos.simRawBaseUnits = simRaw;
              pos.simEntryPriceUsd = simEntryUsd;
            }
            const impactPct = entryPriceUsd > 0 ? ((simEntryUsd - entryPriceUsd) / entryPriceUsd) * 100 : 0;
            this.logActivity(`📊 [SIM $${simStakeUsd.toFixed(0)} ROUTER BUY] ${symbol} | Entry: $${simEntryUsd.toFixed(8)} (${simTokens.toLocaleString()} tokens) | Impact vs $${stakeUsd.toFixed(2)}: ${impactPct >= 0 ? '+' : ''}${impactPct.toFixed(2)}%`);
          }
        } catch {}
      })();
    }

    // Eksekusi Real Order jika mode REAL AUTO-BUY pada lane yang dipilih (termasuk Lane 4 bila activeRealLane === 'lane4')
    const shouldTriggerReal =
      allowRealOrder &&
      !this.settings.dryRun &&
      targetLaneIds.some((id) => this.settings.activeRealLane === 'ALL_REAL' || this.settings.activeRealLane === id);
    if (shouldTriggerReal) {
      const maxBuys = this.settings.maxRealBuys ?? 0;
      const currentBuys = this.settings.realBuysCount ?? 0;

      if (maxBuys > 0 && currentBuys >= maxBuys) {
        this.logActivity(`🛑 [SAFETY AUTO-STOP] Batas Real Buy (${maxBuys}x) telah tercapai! Mengalihkan ke DRY_RUN secara otomatis.`);
        this.settings.dryRun = true;
        this.persistSettings();
      } else {
        const targetLane = this.settings.activeRealLane;
        const activeLaneObj = this.lanes[targetLane === 'ALL_REAL' ? targetLaneIds[0] : targetLane];

        // Jika lane aktif masih memegang posisi riil sebelumnya, lewati order beli ini agar tidak double-entry
        if (activeLaneObj && activeLaneObj.openPosition && activeLaneObj.openPosition.isRealBuy && activeLaneObj.openPosition.mint !== mint) {
          this.logActivity(`⏳ [SKIP REAL BUY] Posisi riil sebelumnya (${activeLaneObj.openPosition.symbol}) masih aktif. Menunda entry real token baru.`);
          return;
        }

        const buyCounterStr = maxBuys > 0 ? `(Transaksi ke-${currentBuys + 1} dari maks ${maxBuys}x)` : `(Transaksi ke-${currentBuys + 1} · Unlimited Mode)`;
        this.logActivity(`⚡ [REAL BUY ORDER] Mengirim real swap order untuk ${targetLane.toUpperCase()} ($${stakeUsd.toFixed(2)} USD)... ${buyCounterStr}`);
        try {
          const submitResult = await this.liveAdapter.submitSwapOrder(this.page, {
            side: 'BUY',
            mint,
            wallet,
            amountBaseUnits: Math.floor(stakeSol * 1_000_000_000).toString(),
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
            this.settings.realBuysCount = currentBuys + 1;
            // Tandai posisi lane yang dieksekusi real agar selalu dijual on-chain
            if (activeLaneObj && activeLaneObj.openPosition) {
              activeLaneObj.openPosition.isRealBuy = true;
              activeLaneObj.openPosition.realBalanceSynced = false;
              activeLaneObj.openPosition.realOrderId = submitResult.orderId;
              activeLaneObj.openPosition.realTxHash = submitResult.hash;
              void this.syncRealTokenBalanceAfterBuy(wallet, mint);
            }

            const buyTotalStr = maxBuys > 0 ? `${this.settings.realBuysCount}/${maxBuys}` : `${this.settings.realBuysCount} (Unlimited)`;
            this.logActivity(`🎉 [REAL BUY SUCCESS] Order Terkirim! OrderId: ${submitResult.orderId} | TxHash: ${submitResult.hash} | Real Buy Ke: ${buyTotalStr}`);

            if (maxBuys > 0 && this.settings.realBuysCount >= maxBuys) {
              this.logActivity(`🛑 [MAX REAL BUYS REACHED] Kuota ${maxBuys}x Real Auto-Buy ($${stakeUsd.toFixed(2)} USD) terpenuhi! Sistem dikembalikan ke DRY_RUN otomatis demi keamanan modal!`);
              this.settings.dryRun = true;
            }
            this.persistSettings();
          } else {
            this.logActivity(`❌ [REAL BUY FAILED] Order ditolak: ${submitResult.error}`);
          }
        } catch (err: any) {
          this.logActivity(`❌ [REAL BUY EXCEPTION] ${err?.message}`);
        }
      }
    }

    this.persistMultiLaneState();

    // Langsung subscribe token ke WebSocket GMGN sub-detik
    void this.ensureTokenSubscribed(mint);

    this.startPositionMonitoring();
    this.startPriceSnapshotPoller(mint);
    const adaptivePaper = openedPositions.find(pos => pos.laneId === 'lane5');
    if (this.settings.dryRun && adaptivePaper && adaptiveWait?.firstValidQuoteAtMs) {
      void this.armDumpRecovery(adaptivePaper, adaptiveWait.firstValidQuoteAtMs);
    }
  }

  private positionPoolAgeExitCapSeconds(pos: FlashPosition, policyCap: number): number {
    return positionPoolAgeExitCapSeconds(pos, policyCap);
  }

  private startPositionMonitoring(): void {
    if (this.positionMonitorTimer) clearInterval(this.positionMonitorTimer);

    // Timer murni in-memory (tanpa panggil API / router AMM) untuk mengecek Hard Timeout per lane & detachedPositions
    this.positionMonitorTimer = setInterval(() => {
      const now = Date.now();
      let hasAnyOpen = false;

      for (const [laneId, lane] of Object.entries(this.lanes)) {
        const pos = lane.openPosition;
        if (!pos) continue;
        hasAnyOpen = true;

        if (this.closingLanes.has(laneId)) continue;
        const def = LANES[laneId];
        const elapsedSec = Math.floor((now - pos.entryTime) / 1000);
        const poolAgeSec = pos.poolCreatedAtMs ? Math.floor((now - pos.poolCreatedAtMs) / 1000) : elapsedSec;
        const isModeBRunner = pos.poolMode === 'MODE_B' && (laneId === 'lane1' || laneId === 'lane2' || laneId === 'lane4');
        const effectiveHardTimeout = laneId === 'lane5'
          ? positionHoldSeconds(def.hardTimeoutSeconds, pos)
          : (isModeBRunner ? (laneId === 'lane2' ? 90 : 60) : def.hardTimeoutSeconds);
        const maxPoolAgeExit = laneId === 'lane5'
          ? this.positionPoolAgeExitCapSeconds(pos, this.adaptivePolicy.maxPoolAgeSeconds ?? (def.hardTimeoutSeconds + 15))
          : (isModeBRunner ? effectiveHardTimeout + 35 : def.hardTimeoutSeconds + (def.id === 'lane3' ? 18 : 15));

        if (laneId === 'lane5' && pos.behaviorState?.factoryPool && poolAgeSec >= maxPoolAgeExit) {
          void this.closeLanePosition(laneId, `POOL_AGE_CAP_${maxPoolAgeExit}S`, pos.currentPriceUsd || pos.entryPriceUsd);
          continue;
        }

        if (laneId === 'lane5' && (pos.devHoldingBand || (pos.adaptiveGuard?.enabled && pos.adaptiveGuard.capSeconds)) && elapsedSec >= effectiveHardTimeout) {
          void this.closeLanePosition(laneId, positionHoldExitReason(def.hardTimeoutSeconds, pos), pos.currentPriceUsd || pos.entryPriceUsd);
          continue;
        }

        // Evaluasi timeout 6s Shakeout Watch (berjalan walau tick WS sedang sepi)
        if (pos.shakeoutWatchStartMs && now - pos.shakeoutWatchStartMs >= SHAKEOUT_WATCH_MS) {
          const curPnl = pos.currentPnlPercent ?? 0;
          const bundNet = pos.shakeoutBundlerNetSol || 0;
          const leadSold = pos.shakeoutLeadSoldSol || 0;
          if (bundNet >= 0 && leadSold < 0.5 && curPnl > -24.0) {
            this.logActivity(`💪 [${def.name}] SHAKEOUT 6s BERTAHAN (PnL ${curPnl.toFixed(1)}%, Bundler Net +${bundNet.toFixed(1)} SOL). Melanjutkan hold runner!`, laneId);
            pos.shakeoutWatchStartMs = undefined;
          } else {
            this.logActivity(`🛑 [${def.name}] STOP LOSS CONFIRMED (6s watch gagal rebound: ${curPnl.toFixed(1)}%, Bundler Net ${bundNet.toFixed(1)} SOL, Lead Sell ${leadSold.toFixed(1)} SOL).`, laneId);
            pos.shakeoutWatchStartMs = undefined;
            const currentPrice = pos.currentPriceUsd || pos.entryPriceUsd;
            const pnlSol = (curPnl / 100) * pos.stakeSol;
            void this.closeLanePosition(laneId, 'STOP_LOSS', currentPrice, curPnl, pnlSol);
            continue;
          }
        }

        // Hard Timeout Exit (baik berdasarkan durasi hold maupun batas umur pool total agar selalu keluar sebelum zona rug)
        if (elapsedSec >= effectiveHardTimeout || (pos.poolCreatedAtMs && poolAgeSec >= maxPoolAgeExit)) {
          const reasonTag = elapsedSec >= effectiveHardTimeout ? positionHoldExitReason(def.hardTimeoutSeconds, pos) : `POOL_AGE_CAP_${maxPoolAgeExit}S`;
          this.logActivity(`⏰ [${def.name}] ${reasonTag} TERCAPAI (hold=${elapsedSec}s, pool=${poolAgeSec}s)! Wajib sell 100% mendahului rug.`, laneId);
          const currentPrice = pos.currentPriceUsd || pos.peakPriceUsd || pos.entryPriceUsd;
          const pnlPercent = ((currentPrice - pos.entryPriceUsd) / pos.entryPriceUsd) * 100;
          const pnlSol = (pnlPercent / 100) * pos.stakeSol;
          void this.closeLanePosition(laneId, reasonTag, currentPrice, pnlPercent, pnlSol);
        }
      }

      for (const pos of [...this.detachedPositions]) {
        hasAnyOpen = true;
        const dKey = `${pos.laneId}:${pos.mint}`;
        if (this.closingDetachedKeys.has(dKey)) continue;
        const def = LANES[pos.laneId];
        const elapsedSec = Math.floor((now - pos.entryTime) / 1000);
        const poolAgeSec = pos.poolCreatedAtMs ? Math.floor((now - pos.poolCreatedAtMs) / 1000) : elapsedSec;
        const isModeBRunner = pos.poolMode === 'MODE_B' && (pos.laneId === 'lane1' || pos.laneId === 'lane2' || pos.laneId === 'lane4');
        const effectiveHardTimeout = pos.laneId === 'lane5'
          ? positionHoldSeconds(def.hardTimeoutSeconds, pos)
          : (isModeBRunner ? (pos.laneId === 'lane2' ? 90 : 60) : def.hardTimeoutSeconds);
        const maxPoolAgeExit = pos.laneId === 'lane5'
          ? this.positionPoolAgeExitCapSeconds(pos, this.adaptivePolicy.maxPoolAgeSeconds ?? (def.hardTimeoutSeconds + 15))
          : (isModeBRunner ? effectiveHardTimeout + 35 : def.hardTimeoutSeconds + (def.id === 'lane3' ? 18 : 15));

        if (pos.laneId === 'lane5' && pos.behaviorState?.factoryPool && poolAgeSec >= maxPoolAgeExit) {
          void this.closeDetachedPosition(pos, `POOL_AGE_CAP_${maxPoolAgeExit}S`, pos.currentPriceUsd || pos.entryPriceUsd);
          continue;
        }

        if (pos.laneId === 'lane5' && (pos.devHoldingBand || (pos.adaptiveGuard?.enabled && pos.adaptiveGuard.capSeconds)) && elapsedSec >= effectiveHardTimeout) {
          void this.closeDetachedPosition(pos, positionHoldExitReason(def.hardTimeoutSeconds, pos), pos.currentPriceUsd || pos.entryPriceUsd);
          continue;
        }

        if (pos.shakeoutWatchStartMs && now - pos.shakeoutWatchStartMs >= SHAKEOUT_WATCH_MS) {
          const curPnl = pos.currentPnlPercent ?? 0;
          const bundNet = pos.shakeoutBundlerNetSol || 0;
          const leadSold = pos.shakeoutLeadSoldSol || 0;
          if (bundNet >= 0 && leadSold < 0.5 && curPnl > -24.0) {
            this.logActivity(`💪 [${def.name} BG] SHAKEOUT 6s BERTAHAN untuk ${pos.symbol} (Bundler Net +${bundNet.toFixed(1)} SOL). Hold runner!`, pos.laneId);
            pos.shakeoutWatchStartMs = undefined;
          } else {
            this.logActivity(`🛑 [${def.name} BG] STOP LOSS CONFIRMED untuk ${pos.symbol} (6s watch gagal: ${curPnl.toFixed(1)}%).`, pos.laneId);
            pos.shakeoutWatchStartMs = undefined;
            const currentPrice = pos.currentPriceUsd || pos.entryPriceUsd;
            const pnlSol = (curPnl / 100) * pos.stakeSol;
            void this.closeDetachedPosition(pos, 'STOP_LOSS', currentPrice, curPnl, pnlSol);
            continue;
          }
        }

        if (elapsedSec >= effectiveHardTimeout || (pos.poolCreatedAtMs && poolAgeSec >= maxPoolAgeExit)) {
          const reasonTag = elapsedSec >= effectiveHardTimeout ? positionHoldExitReason(def.hardTimeoutSeconds, pos) : `POOL_AGE_CAP_${maxPoolAgeExit}S`;
          this.logActivity(`⏰ [${def.name} BG] ${reasonTag} TERCAPAI untuk ${pos.symbol} (hold=${elapsedSec}s, pool=${poolAgeSec}s)! Mengecek kuotasi exit AMM...`, pos.laneId);
          const currentPrice = pos.currentPriceUsd || pos.peakPriceUsd || pos.entryPriceUsd;
          const pnlPercent = ((currentPrice - pos.entryPriceUsd) / pos.entryPriceUsd) * 100;
          const pnlSol = (pnlPercent / 100) * pos.stakeSol;
          void this.closeDetachedPosition(pos, reasonTag, currentPrice, pnlPercent, pnlSol);
        }
      }

      if (!hasAnyOpen) {
        if (this.positionMonitorTimer) {
          clearInterval(this.positionMonitorTimer);
          this.positionMonitorTimer = null;
        }
      }
    }, 500);
  }

  /**
   * Price Snapshot Poller per mint — setiap 2 detik, query 1x sell swap quote real ke AMM.
   * Menyimpan snapshot untuk semua lane & detachedPositions yang memegang mint tersebut.
   */
  private startPriceSnapshotPoller(mint: string): void {
    const existing = this.priceSnapshotTimers.get(mint);
    if (existing) clearInterval(existing);

    const timer = setInterval(async () => {
      const matchingTargets: FlashPosition[] = [];
      for (const l of Object.values(this.lanes)) {
        if (l.openPosition?.mint === mint && !this.closingLanes.has(l.id)) {
          matchingTargets.push(l.openPosition);
        }
      }
      for (const dPos of this.detachedPositions) {
        if (dPos.mint === mint && !this.closingDetachedKeys.has(`${dPos.laneId}:${dPos.mint}`)) {
          matchingTargets.push(dPos);
        }
      }

      if (matchingTargets.length === 0) {
        clearInterval(timer);
        this.priceSnapshotTimers.delete(mint);
        return;
      }

      // Mutex & prioritas exit: hindari concurrent query dan beri prioritas 100% jika ada lane sedang closing
      if (this.snapshotInFlight.has(mint) || this.closingLanes.size > 0 || this.closingDetachedKeys.size > 0 || this.tabReloadInFlight) return;
      this.snapshotInFlight.add(mint);

      try {
        const refPos = matchingTargets[0];
        const now = Date.now();
        const elapsedSec = Math.floor((now - refPos.entryTime) / 1000);

        let realPrice: number | null = null;
        let validSellQuote: SwapRouteResult | undefined;
        let priceSource: 'AMM' | 'WS' = 'WS';

        if (this.page && !this.page.isClosed()) {
          try {
            const sellRoute = await getBrowserSellSwapRoute(
              this.page,
              mint,
              refPos.wallet,
              refPos.rawBaseUnits,
              refPos.decimals,
              this.settings.sellSlippagePercent,
              1
            );
            if (sellRoute.ok && sellRoute.impliedPriceUsd && sellRoute.impliedPriceUsd > 0) {
              realPrice = sellRoute.impliedPriceUsd;
              validSellQuote = sellRoute;
              priceSource = 'AMM';
              this.consecutiveNoRouteMap.set(mint, 0);
            } else {
              const errStr = (sellRoute.error || '').toLowerCase();
              const isNoLiq =
                errStr.includes('no route') ||
                errStr.includes('little pool hit') ||
                errStr.includes('zero liquidity') ||
                errStr.includes('no external pool') ||
                errStr.includes('insufficient liquidity') ||
                errStr.includes('empty');
              if (isNoLiq) {
                const count = (this.consecutiveNoRouteMap.get(mint) || 0) + 1;
                this.consecutiveNoRouteMap.set(mint, count);
                if (count >= 2) {
                  this.logActivity(`🚨 [LP DEAD / NO ROUTE 2x] ${refPos.symbol} (${mint.slice(0, 8)}...) gagal rute jual 2x berturut-turut (${sellRoute.error}). Memotong posisi sebagai RUGPULL!`);
                  this.consecutiveNoRouteMap.delete(mint);
                  for (const pos of matchingTargets) {
                    const isDetached = this.detachedPositions.includes(pos);
                    if (isDetached) {
                      void this.closeDetachedPosition(pos, 'LP_DEAD_NO_ROUTE', 0, -100, -pos.stakeSol);
                    } else {
                      void this.closeLanePosition(pos.laneId, 'LP_DEAD_NO_ROUTE', 0, -100, -pos.stakeSol);
                    }
                  }
                  this.snapshotInFlight.delete(mint);
                  return;
                }
              }
            }
          } catch {}
        }

        if (!realPrice || realPrice <= 0) {
          realPrice = refPos.currentPriceUsd || refPos.entryPriceUsd;
          priceSource = 'WS';
        }

        const pnlPct = ((realPrice - refPos.entryPriceUsd) / refPos.entryPriceUsd) * 100;
        const snap: PriceSnapshot = {
          sec: elapsedSec,
          priceUsd: realPrice,
          pnlPct: Number(pnlPct.toFixed(2)),
          source: priceSource,
        };

        for (const pos of matchingTargets) {
          if (!pos.priceSnapshots) pos.priceSnapshots = [];
          const lastSnap = pos.priceSnapshots[pos.priceSnapshots.length - 1];
          if (!lastSnap || lastSnap.sec < elapsedSec) {
            pos.priceSnapshots.push(pos.behaviorState ? { ...snap, observedAtMs: Date.now() } : snap);
            pos.lastSnapshotSec = elapsedSec;
          }
          if (pos.behaviorState) updateShape(pos, Date.now());
          if (priceSource === 'AMM') {
            pos.currentPriceUsd = realPrice;
          }

          if ((!pos.tokenName || pos.symbol === 'SYNDICATE') && elapsedSec >= 4) {
            void this.metadataStore.resolve(this.page, mint).then((metadata: any) => {
              if (symbolKey(metadata?.symbol)) {
                pos.symbol = metadata.symbol;
                pos.tokenName = metadata.name || metadata.symbol;
                if (pos.laneId === 'lane5') {
                  this.guardStore.resolveSymbol(mint, metadata.symbol);
                  this.behaviorHistory.observe(pos);
                }
              }
            }).catch(() => {});
          }
        }

        this.logActivity(
          `📸 [AMM SNAPSHOT +${elapsedSec}s] ${refPos.symbol} | $${realPrice.toFixed(8)} (${pnlPct >= 0 ? '+' : ''}${pnlPct.toFixed(1)}%) [${priceSource}]`
        );

        // Guard Momentum Stall +4s (Mode A): jika harga AMM riil di +4s macet/turun dibanding +2s (Δ(4-2) <= +0.3% & < +12%),
        // indikasi gelombang pancingan sepi / pasukan Dev langsung flip jual -> exit cepat sebelum fast-rug!
        if (priceSource === 'AMM' && refPos.poolMode === 'MODE_A' && elapsedSec >= 4 && elapsedSec <= 5 && snap.pnlPct < 12.0) {
          const snap2 = refPos.priceSnapshots?.find((s) => s.sec >= 2 && s.sec <= 3 && s.source === 'AMM');
          if (snap2) {
            const delta42 = Number((snap.pnlPct - snap2.pnlPct).toFixed(2));
            if (delta42 <= 0.3) {
              const stallTargets = matchingTargets.filter((pos) =>
                pos.laneId === 'lane5' ? this.adaptivePolicy.enableStall4sGuard !== false : true
              );
              const skippedLane5 = matchingTargets.some(
                (pos) => pos.laneId === 'lane5' && this.adaptivePolicy.enableStall4sGuard === false
              );
              this.logActivity(
                `🛑 [MOMENTUM STALL +4s] ${refPos.symbol} (${mint.slice(0, 8)}...) Mode A macet: +2s=${snap2.pnlPct >= 0 ? '+' : ''}${snap2.pnlPct.toFixed(1)}% -> +4s=${snap.pnlPct >= 0 ? '+' : ''}${snap.pnlPct.toFixed(1)}% (Δ=${delta42 >= 0 ? '+' : ''}${delta42.toFixed(1)}% <= +0.3%). Exit ${stallTargets.length} lane${skippedLane5 ? ' (Lane 5 hold adaptif!)' : '!'}`
              );
              for (const pos of stallTargets) {
                const isDetached = this.detachedPositions.includes(pos);
                if (isDetached) {
                  if (!this.closingDetachedKeys.has(`${pos.laneId}:${pos.mint}`)) {
                    void this.closeDetachedPosition(pos, 'MOMENTUM_STALL_4S', realPrice);
                  }
                } else {
                  if (!this.closingLanes.has(pos.laneId)) {
                    void this.closeLanePosition(pos.laneId, 'MOMENTUM_STALL_4S', realPrice);
                  }
                }
              }
            }
          }
        }
        if (this.settings.dryRun) {
          await Promise.allSettled(matchingTargets.filter(pos => pos.adaptiveDumpRecovery)
            .map(pos => this.checkDumpRecoveryExit(pos, refPos, validSellQuote)));
        }
      } catch {}

      this.snapshotInFlight.delete(mint);
    }, 2000);

    this.priceSnapshotTimers.set(mint, timer);
  }

  private async checkDumpRecoveryExit(pos: FlashPosition, refPos: FlashPosition, observedQuote?: SwapRouteResult): Promise<void> {
    const recovery = pos.adaptiveDumpRecovery;
    if (!recovery || !this.page || this.page.isClosed() || !this.isOpenRecoveryPosition(pos)) return;
    const sameOrder = pos.wallet === refPos.wallet && pos.rawBaseUnits === refPos.rawBaseUnits &&
      pos.decimals === refPos.decimals;
    const quote = sameOrder ? observedQuote : await getBrowserSellSwapRoute(this.page, pos.mint,
      pos.wallet, pos.rawBaseUnits, pos.decimals, this.settings.sellSlippagePercent, 1);
    if (!quote?.ok || !(Number(quote.quote?.outAmount) > 0) ||
      !(Number(quote.impliedPriceUsd) >= recovery.targetPriceUsd)) return;
    if (!this.isRunning || !this.settings.dryRun || pos.isRealBuy || !this.isOpenRecoveryPosition(pos)) return;

    const now = Date.now();
    const policy = this.adaptivePolicy;
    if (now >= pos.entryTime + positionHoldSeconds(policy.hardTimeoutSeconds, pos) * 1000 ||
      now >= (pos.poolCreatedAtMs ?? pos.entryTime) + this.positionPoolAgeExitCapSeconds(pos, policy.maxPoolAgeSeconds) * 1000) return;

    if (this.lanes.lane5.openPosition === pos) {
      void this.closeLanePosition('lane5', DUMP_RECOVERY_EXIT, undefined, undefined, undefined, quote);
    } else {
      void this.closeDetachedPosition(pos, DUMP_RECOVERY_EXIT, undefined, undefined, undefined, quote);
    }
  }

  /** Evaluasi bersama aturan TP, Trailing Stop, dan Stop Loss untuk satu posisi. */
  private evaluatePositionExitTick(pos: FlashPosition, currentPriceUsd: number, now: number, isDetached: boolean): string | null {
    const def = LANES[pos.laneId];
    const elapsedSec = Math.floor((now - pos.entryTime) / 1000);
    const pnlPercent = ((currentPriceUsd - pos.entryPriceUsd) / pos.entryPriceUsd) * 100;
    const pnlUsd = (pnlPercent / 100) * pos.stakeUsd;

    pos.currentPriceUsd = currentPriceUsd;
    pos.currentPnlPercent = Number(pnlPercent.toFixed(2));
    pos.unrealizedPnlUsd = Number(pnlUsd.toFixed(2));
    pos.lastQuoteTime = now;

    if (currentPriceUsd > (pos.peakPriceUsd || 0)) pos.peakPriceUsd = currentPriceUsd;
    if (pnlPercent > (pos.peakPnlPercent || 0)) pos.peakPnlPercent = pnlPercent;

    if (!isDetached) {
      const lane = this.lanes[pos.laneId];
      const lastLog = lane.lastTickLogAt || 0;
      if (now - lastLog >= 3000) {
        lane.lastTickLogAt = now;
        const sign = pnlPercent >= 0 ? '+' : '';
        this.logActivity(`[TICK ${def.tag}] +${elapsedSec}s | ${pos.symbol} | Price: $${currentPriceUsd.toFixed(8)} | PnL: ${sign}${pnlPercent.toFixed(1)}% (${sign}$${pnlUsd.toFixed(2)}) | Peak: +${pos.peakPnlPercent.toFixed(1)}%`, pos.laneId);
        this.persistMultiLaneState();
      }
    }

    if (pos.laneId === 'lane5' && pos.behaviorState?.factoryPool) {
      const cap = this.positionPoolAgeExitCapSeconds(pos, this.adaptivePolicy.maxPoolAgeSeconds);
      if (now >= (pos.poolCreatedAtMs ?? pos.entryTime) + cap * 1000) return `POOL_AGE_CAP_${cap}S`;
    }

    if (pos.laneId === 'lane5' && (pos.devHoldingBand || pos.adaptiveGuard?.enabled) && elapsedSec >= positionHoldSeconds(def.hardTimeoutSeconds, pos)) {
      return positionHoldExitReason(def.hardTimeoutSeconds, pos);
    }

    if (pnlPercent >= def.tpPercent) {
      const sign = pnlPercent >= 0 ? '+' : '';
      this.logActivity(`🚀 [${def.name}${isDetached ? ' BG' : ''}] TAKE PROFIT +${def.tpPercent}% TERCAPAI (${sign}${pnlPercent.toFixed(1)}%) pada detik ke-${elapsedSec}!`, pos.laneId);
      return 'TAKE_PROFIT';
    }

    if (def.trailingTriggerPercent && def.trailingDistancePercent) {
      if (pos.peakPnlPercent >= def.trailingTriggerPercent) {
        const drawdown = pos.peakPnlPercent - pnlPercent;
        if (drawdown >= def.trailingDistancePercent) {
          this.logActivity(`📉 [${def.name}${isDetached ? ' BG' : ''}] TRAILING STOP TRIGGERED (Drawdown ${drawdown.toFixed(1)}% dari puncak +${pos.peakPnlPercent.toFixed(1)}%) pada detik ke-${elapsedSec}!`, pos.laneId);
          return 'TRAILING_STOP';
        }
      }
    }

    const useTwoTierShakeout = pos.poolMode === 'MODE_B' && (pos.laneId === 'lane1' || pos.laneId === 'lane2' || pos.laneId === 'lane4' || pos.laneId === 'lane5');
    if (useTwoTierShakeout) {
      // 1. Hard SL darurat (-28%): cut instan tanpa tunggu
      if (pnlPercent <= MODE_B_HARD_SL_PERCENT) {
        this.logActivity(`🛑 [${def.name}${isDetached ? ' BG' : ''}] HARD STOP LOSS TRIGGERED (${pnlPercent.toFixed(1)}% <= ${MODE_B_HARD_SL_PERCENT}%). Cut instan!`, pos.laneId);
        pos.shakeoutWatchStartMs = undefined;
        return 'STOP_LOSS';
      }

      // 2. Jika sedang dalam 6s Shakeout Watch: pantau rebound atau kegagalan serapan
      if (pos.shakeoutWatchStartMs) {
        if (pnlPercent < (pos.shakeoutLowPnlPercent ?? pnlPercent)) {
          pos.shakeoutLowPnlPercent = pnlPercent;
        }
        const bundNet = pos.shakeoutBundlerNetSol || 0;
        const reboundFromLow = pnlPercent - (pos.shakeoutLowPnlPercent ?? pnlPercent);

        // Gagal cepat jika bundler ikut net-sell >= 1.5 SOL sambil harga tetap di bawah Soft SL (pola 3_7ewWriQ1)
        if (bundNet <= -1.5 && pnlPercent <= def.stopLossPercent) {
          this.logActivity(`🛑 [${def.name}${isDetached ? ' BG' : ''}] SHAKEOUT GAGAL (Bundler ikut jual ${bundNet.toFixed(1)} SOL, PnL ${pnlPercent.toFixed(1)}%). Cut segera!`, pos.laneId);
          pos.shakeoutWatchStartMs = undefined;
          return 'STOP_LOSS';
        }

        // Berhasil terserap jika pulih di atas Soft SL atau memantul >= +3% dari titik dasar (pola FxN1Fuoh/6DZBNgyt/3PeQHXGF)
        if (pnlPercent > def.stopLossPercent || reboundFromLow >= 3.0) {
          this.logActivity(`💪 [${def.name}${isDetached ? ' BG' : ''}] SHAKEOUT TERSERAP! Rebound ke ${pnlPercent.toFixed(1)}% (+${reboundFromLow.toFixed(1)}% dari low, Bundler Net ${bundNet >= 0 ? '+' : ''}${bundNet.toFixed(1)} SOL). Hold runner!`, pos.laneId);
          pos.shakeoutWatchStartMs = undefined;
          return null;
        }

        // Belum 6s: tetap tahan dalam jendela konfirmasi
        if (now - pos.shakeoutWatchStartMs < SHAKEOUT_WATCH_MS) {
          return null;
        }

        // Sudah >= 6s: evaluasi final
        const leadSold = pos.shakeoutLeadSoldSol || 0;
        if (bundNet >= 0 && leadSold < 0.5 && pnlPercent > -24.0) {
          this.logActivity(`💪 [${def.name}${isDetached ? ' BG' : ''}] SHAKEOUT 6s BERTAHAN (Bundler Net +${bundNet.toFixed(1)} SOL). Melanjutkan hold!`, pos.laneId);
          pos.shakeoutWatchStartMs = undefined;
          return null;
        }
        this.logActivity(`🛑 [${def.name}${isDetached ? ' BG' : ''}] STOP LOSS CONFIRMED (6s watch gagal: ${pnlPercent.toFixed(1)}%, Bundler Net ${bundNet.toFixed(1)} SOL).`, pos.laneId);
        pos.shakeoutWatchStartMs = undefined;
        return 'STOP_LOSS';
      }

      // 3. Baru menyentuh Soft SL (-15%): mulai 6s Shakeout Watch (tahan 1x shakeout 3azG8rmt)
      if (pnlPercent <= def.stopLossPercent) {
        pos.shakeoutWatchStartMs = now;
        pos.shakeoutLowPnlPercent = pnlPercent;
        pos.shakeoutBundlerNetSol = 0;
        pos.shakeoutLeadSoldSol = 0;
        pos.shakeoutTriggeredBySniper = Boolean(pos.lastSniperDumpAtMs && now - pos.lastSniperDumpAtMs <= 5000);
        const sniperNote = pos.shakeoutTriggeredBySniper ? ` · Sniper 3azG8r -${(pos.lastSniperDumpSol || 0).toFixed(1)} SOL` : '';
        this.logActivity(`🛡️ [${def.name}${isDetached ? ' BG' : ''}] SHAKEOUT WATCH 6s AKTIF (${pnlPercent.toFixed(1)}% <= ${def.stopLossPercent}%${sniperNote}). Memantau serapan bundler/rebound...`, pos.laneId);
        return null;
      }
    } else if (pnlPercent <= def.stopLossPercent) {
      this.logActivity(`🛑 [${def.name}${isDetached ? ' BG' : ''}] STOP LOSS TRIGGERED (${pnlPercent.toFixed(1)}% <= ${def.stopLossPercent}%). Menghentikan kerugian.`, pos.laneId);
      return 'STOP_LOSS';
    }

    return null;
  }

  /**
   * Evaluasi Sub-Detik Posisi Berdasarkan WebSocket GMGN channel 'token_stat'
   * MURNI EVENT-DRIVEN IN-MEMORY PERSIS SEPERTI ADD-FOL / GOLDEN!
   * Swap router AMM HANYA dipanggil saat posisi benar-benar di-close (TP / SL / Timeout / Dump).
   */
  private handlePriceTick(mint: string, currentPriceUsd: number): void {
    if (currentPriceUsd <= 0) return;
    const now = Date.now();

    for (const [laneId, lane] of Object.entries(this.lanes)) {
      const pos = lane.openPosition;
      if (!pos || pos.mint !== mint) continue;
      if (this.closingLanes.has(laneId)) continue;

      const reason = this.evaluatePositionExitTick(pos, currentPriceUsd, now, false);
      if (reason) {
        const pnlPercent = ((currentPriceUsd - pos.entryPriceUsd) / pos.entryPriceUsd) * 100;
        const pnlSol = (pnlPercent / 100) * pos.stakeSol;
        void this.closeLanePosition(laneId, reason, currentPriceUsd, pnlPercent, pnlSol);
      }
    }

    for (const dPos of [...this.detachedPositions]) {
      if (dPos.mint !== mint) continue;
      const dKey = `${dPos.laneId}:${dPos.mint}`;
      if (this.closingDetachedKeys.has(dKey)) continue;

      const reason = this.evaluatePositionExitTick(dPos, currentPriceUsd, now, true);
      if (reason) {
        const pnlPercent = ((currentPriceUsd - dPos.entryPriceUsd) / dPos.entryPriceUsd) * 100;
        const pnlSol = (pnlPercent / 100) * dPos.stakeSol;
        void this.closeDetachedPosition(dPos, reason, currentPriceUsd, pnlPercent, pnlSol);
      }
    }

    this.persistMultiLaneState();
  }

  private async closeLanePosition(
    laneId: string,
    reason: string,
    exitPriceUsd?: number,
    pnlPercent?: number,
    pnlSol?: number,
    paperSellQuote?: SwapRouteResult
  ): Promise<void> {
    const lane = this.lanes[laneId];
    if (!lane || !lane.openPosition) return;
    if (this.closingLanes.has(laneId)) return;

    this.closingLanes.add(laneId);
    const pos = lane.openPosition;
    lane.openPosition = null; // Kunci & lepas posisi secara instan agar tidak ada trigger concurrent lain yang menduplikasi exit!

    try {
      await this.finalizePositionExit(laneId, pos, reason, exitPriceUsd, pnlPercent, pnlSol, paperSellQuote);
    } finally {
      this.closingLanes.delete(laneId);
    }
  }

  private async closeDetachedPosition(
    pos: FlashPosition,
    reason: string,
    exitPriceUsd?: number,
    pnlPercent?: number,
    pnlSol?: number,
    paperSellQuote?: SwapRouteResult
  ): Promise<void> {
    const dKey = `${pos.laneId}:${pos.mint}`;
    if (this.closingDetachedKeys.has(dKey)) return;

    this.closingDetachedKeys.add(dKey);
    this.detachedPositions = this.detachedPositions.filter((p) => p !== pos);

    try {
      await this.finalizePositionExit(pos.laneId, pos, reason, exitPriceUsd, pnlPercent, pnlSol, paperSellQuote);
    } finally {
      this.closingDetachedKeys.delete(dKey);
    }
  }

  private async quoteExitRoute(pos: FlashPosition, wallet: string, amount: string) {
    const page = this.page!;
    return selectSellQuote({
      mint: pos.mint,
      pool: pos.poolAddress,
      primary: () => getBrowserSellSwapRoute(page, pos.mint, wallet, amount,
        pos.decimals, this.settings.sellSlippagePercent, 1, pos.poolAddress),
      fallback: () => getBrowserSellSwapRoute(page, pos.mint, wallet, amount,
        pos.decimals, this.settings.sellSlippagePercent, 1, undefined, true),
      record: (phase, route) => {
        if (!pos.adaptiveEntryWait) return;
        try {
          appendFileSync(join(this.dataDir, 'adaptive-exit-routes.jsonl'), JSON.stringify({
            id: pos.adaptiveEntryWait.id, mint: pos.mint, phase,
            observedAtMs: Date.now(), expectedPool: pos.poolAddress, ...route,
          }) + '\n');
        } catch {}
      },
    });
  }

  private async finalizePositionExit(
    laneId: string,
    pos: FlashPosition,
    reason: string,
    exitPriceUsd?: number,
    pnlPercent?: number,
    pnlSol?: number,
    paperSellQuote?: SwapRouteResult
  ): Promise<void> {
    const lane = this.lanes[laneId];
    const def = LANES[laneId];
    const exitTime = Date.now();
    if (pos.behaviorState) updateShape(pos, exitTime);
    const policyAudit = laneId === 'lane5' ? {
      ...(pos.devHoldingBand ? { entryClass: pos.entryClass, devHoldingPct: pos.devHoldingPct, devHoldingBand: pos.devHoldingBand } : {}),
      ...(pos.parentExitReason !== undefined ? { entryClass: pos.entryClass,
        parentExitReason: pos.parentExitReason, parentPnl: pos.parentPnl } : {}),
      behaviorState: pos.behaviorState, shapeSoFar: pos.shapeSoFar,
      adaptiveGuard: pos.adaptiveGuard ? structuredClone(pos.adaptiveGuard) : undefined,
      adaptiveEntryWait: pos.adaptiveEntryWait ? { ...pos.adaptiveEntryWait } : undefined,
      adaptiveDumpRecovery: pos.adaptiveDumpRecovery,
      adaptivePolicyEntry: pos.adaptivePolicyEntry,
      adaptivePolicyExit: captureTradePolicy(this.adaptivePolicy, exitTime),
      adaptivePolicyTimeline: (pos.adaptivePolicyTimeline || []).map(p => ({ ...p })),
    } : {};
    const elapsedSec = Math.floor((exitTime - pos.entryTime) / 1000);
    const wallet = pos.wallet || this.currentWallet || DEFAULT_SWAP_WALLET;

    const lastCurPrice = pos.currentPriceUsd || pos.entryPriceUsd;
    const lastCurPct = ((lastCurPrice - pos.entryPriceUsd) / pos.entryPriceUsd) * 100;
    let finalPnlSol = pnlSol ?? ((lastCurPct / 100) * pos.stakeSol);
    let finalPnlPercent = pnlPercent ?? lastCurPct;
    let finalPriceUsd = exitPriceUsd ?? lastCurPrice;
    let sellRouteData: any = null;

    // Recovery uses the fresh paper sell quote that reached its target.
    // Other exits request a new route at close to verify the price and liquidity.
    if (reason === 'DEV_EARLY_REMOVE') {
      finalPnlPercent = -100;
      finalPnlSol = -pos.stakeSol;
      finalPriceUsd = 0;
    } else if (paperSellQuote || (this.page && !this.page.isClosed())) {
      try {
        const t0 = Date.now();
        const sellRoute = paperSellQuote ?? await this.quoteExitRoute(pos, wallet, pos.rawBaseUnits);
        const latency = Date.now() - t0;
        if (sellRoute.ok && sellRoute.quote) {
          const solOut = Number(sellRoute.quote.outAmount || 0) / 1e9;
          finalPnlSol = solOut - pos.stakeSol;
          finalPnlPercent = (finalPnlSol / pos.stakeSol) * 100;
          finalPriceUsd = sellRoute.impliedPriceUsd || (solOut * this.solPriceUsd) / (pos.tokenAmount > 0 ? pos.tokenAmount : 1);
          sellRouteData = sellRoute.routeData;
          this.logActivity(`⚡ [EXIT SWAP ROUTE] Kuotasi sell didapat: ${solOut.toFixed(4)} SOL ($${(solOut * this.solPriceUsd).toFixed(2)}) | Price: $${finalPriceUsd.toFixed(8)} | Latency: ${latency}ms`, laneId);
        } else {
          const errStr = (sellRoute.error || '').toLowerCase();
          const isNoLiquidityRug =
            errStr.includes('no route') ||
            errStr.includes('no external pool') ||
            errStr.includes('zero liquidity') ||
            errStr.includes('little pool hit') ||
            errStr.includes('insufficient liquidity') ||
            errStr.includes('pool not found') ||
            errStr.includes('route not found') ||
            errStr.includes('cannot swap') ||
            errStr.includes('empty');
          if (isNoLiquidityRug) {
            this.logActivity(`🚨 [EXIT SWAP ROUTE RUGPULL] Router gagal karena pool kosong/mati (${sellRoute.error || 'Unknown'}). Memaksa PnL -100%!`, laneId);
            finalPnlPercent = -100;
            finalPnlSol = -pos.stakeSol;
            finalPriceUsd = 0;
            reason = `RUGPULL_${reason}`;
          } else {
            this.logActivity(`⚠️ [EXIT SWAP ROUTE WARNING] Router gagal sementara (${sellRoute.error || 'Unknown'}). Menggunakan estimasi harga terakhir.`, laneId);
          }
        }
      } catch (err: any) {
        this.logActivity(`⚠️ [EXIT SWAP ROUTE ERROR] ${err?.message}`, laneId);
      }
    }

    // Jika posisi ini dibeli secara nyata on-chain: Kirim real sell order ke GMGN dengan saldo token RIIL on-chain
    const isRealLane = pos.isRealBuy === true;
    let realSellSucceeded = false;
    let realSellRugError: string | null = null;
    const isDeadPoolErr = (errStr: string) => {
      const low = String(errStr || '').toLowerCase();
      return (
        low.includes('no route') ||
        low.includes('route not found') ||
        low.includes('insufficient liquidity') ||
        low.includes('pool closed') ||
        low.includes('could not find any route')
      );
    };
    if (isRealLane && this.page && !this.page.isClosed()) {
      this.logActivity(`⚡ [REAL SELL ORDER] Eksekusi Real Sell On-Chain untuk ${def.name} ($${pos.stakeUsd.toFixed(2)} USD)...`, laneId);
      try {
        // Jika saldo riil pasca-buy sudah tersinkron di background, 0ms delay! Hanya query RPC jika belum sempat sinkron.
        let sellAmountRaw = pos.rawBaseUnits;
        let routeDataToUse = sellRouteData;
        if (!pos.realBalanceSynced) {
          const realBal = await this.fetchRealTokenBalanceRaw(wallet, pos.mint);
          if (realBal && realBal !== '0') {
            sellAmountRaw = realBal;
            if (realBal !== pos.rawBaseUnits) routeDataToUse = null;
          }
        }
        if (!routeDataToUse) {
          const freshRoute = await this.quoteExitRoute(pos, wallet, sellAmountRaw);
          if (freshRoute.ok) {
            routeDataToUse = freshRoute.routeData;
          } else if (isDeadPoolErr(freshRoute.error || '')) {
            realSellRugError = freshRoute.error || 'NO_ROUTE';
          }
        }
        if (routeDataToUse) {
          const submitSell = await this.liveAdapter.submitSwapOrder(this.page, {
            side: 'SELL',
            mint: pos.mint,
            wallet,
            amountBaseUnits: sellAmountRaw,
            routeData: routeDataToUse,
            config: {
              buySlippagePercent: this.settings.buySlippagePercent,
              sellSlippagePercent: this.settings.sellSlippagePercent,
              priorityFeeSol: this.settings.priorityFeeSol,
              tipFeeSol: this.settings.tipFeeSol,
            } as any,
            solUsd: this.solPriceUsd,
            tokenPriceUsd: finalPriceUsd,
          });
          realSellSucceeded = Boolean(submitSell.ok);
          this.logActivity(`[REAL SELL RES] Status: ${submitSell.ok ? 'SUKSES' : 'GAGAL'} | Qty: ${sellAmountRaw} | Hash/Order: ${submitSell.hash || submitSell.orderId || submitSell.error}`, laneId);
          if (!submitSell.ok && isDeadPoolErr(submitSell.error || '')) {
            realSellRugError = submitSell.error || 'NO_ROUTE';
          }
        } else {
          this.logActivity(`❌ [REAL SELL ABORT] Tidak ada rute sell untuk saldo riil ${sellAmountRaw}.`, laneId);
        }
      } catch (err: any) {
        this.logActivity(`❌ [REAL SELL ERROR] ${err?.message}`, laneId);
      }
    }

    // Jika real sell GAGAL karena pool sudah kosong/mati (no route), WAJIB paksa PnL -100% agar akuntansi dashboard 100% jujur & auto-reclaim jalan!
    if (isRealLane && !realSellSucceeded && realSellRugError) {
      this.logActivity(`🚨 [REAL SELL RUGPULL] Real Sell GAGAL karena pool kosong/mati (${realSellRugError}). Memaksa PnL tercatat -100%!`, laneId);
      finalPnlPercent = -100;
      finalPnlSol = -pos.stakeSol;
      finalPriceUsd = 0;
      reason = reason.startsWith('RUGPULL_') ? reason : 'RUGPULL_REAL_SELL_FAILED';
    }

    const finalPnlUsd = (finalPnlPercent / 100) * pos.stakeUsd;
    if (laneId === 'lane5' && !isRealLane && pos.adaptiveEntryWait) {
      const isTerminalLoss = finalPnlPercent <= -99 && reason !== 'RUNNER_SHUTDOWN';
      const feeUsd = pos.stakeUsd * (isTerminalLoss ? .01 : .02)
        + (pos.stakeUsd / pos.stakeSol) * .000225 * (isTerminalLoss ? 1 : 2);
      const netUsd = sellRouteData || isTerminalLoss ? finalPnlUsd - feeUsd : null;
      this.recordAdaptivePaper({
        id: pos.adaptiveEntryWait.id, mint: pos.mint, symbol: pos.symbol, pool: pos.poolAddress,
        phase: 'GMGN_EXIT', atMs: Date.now(), exitTime, reason, pnlPct: finalPnlPercent,
        grossUsd: finalPnlUsd, modeledFeeUsd: feeUsd,
        netUsd,
        netUsdSlippageStress: netUsd === null ? null :
          netUsd - Math.max(0, pos.stakeUsd + finalPnlUsd) * (1 - PAPER_STRESS_PROCEEDS_MULTIPLIER),
        quoteStatus: sellRouteData ? 'GMGN_QUOTE' : isTerminalLoss ? 'TERMINAL_LOSS' : 'NO_EXECUTABLE_QUOTE',
      });
    }

    // Kuotasi Router Swap AMM asli untuk Simulasi Price 2 ($5) pada saat exit (tanpa auto-buy/eksekusi on-chain)
    let simRouterStakeUsd: number | undefined;
    let simRouterEntryPriceUsd: number | undefined;
    let simRouterExitPriceUsd: number | undefined;
    let simRouterPnlPercent: number | undefined;
    let simRouterPnlUsd: number | undefined;

    if (pos.simRawBaseUnits && pos.simEntryPriceUsd && pos.simStakeUsd) {
      simRouterStakeUsd = pos.simStakeUsd;
      simRouterEntryPriceUsd = pos.simEntryPriceUsd;
      const isRugSim = finalPriceUsd <= 0 || finalPnlPercent <= -99 || reason.includes('RUG') || reason === 'DEV_EARLY_REMOVE';
      if (isRugSim) {
        simRouterExitPriceUsd = 0;
        simRouterPnlPercent = -100;
        simRouterPnlUsd = -pos.simStakeUsd;
      } else if (this.page && !this.page.isClosed()) {
        try {
          const simSellRoute = await getBrowserSellSwapRoute(
            this.page,
            pos.mint,
            wallet,
            pos.simRawBaseUnits,
            pos.decimals,
            this.settings.sellSlippagePercent,
            1
          );
          if (simSellRoute.ok && simSellRoute.impliedPriceUsd && simSellRoute.impliedPriceUsd > 0) {
            simRouterExitPriceUsd = simSellRoute.impliedPriceUsd;
            simRouterPnlPercent = ((simRouterExitPriceUsd - pos.simEntryPriceUsd) / pos.simEntryPriceUsd) * 100;
            simRouterPnlUsd = (simRouterPnlPercent / 100) * pos.simStakeUsd;
          }
        } catch {}
      }
    }

    const record: FlashTradeRecord = {
      laneId,
      laneName: def.name,
      mint: pos.mint,
      symbol: pos.symbol,
      tokenName: pos.tokenName,
      wallet,
      entryTime: pos.entryTime,
      poolCreatedAtMs: pos.poolCreatedAtMs,
      exitTime,
      elapsedSeconds: elapsedSec,
      entryPriceUsd: pos.entryPriceUsd,
      exitPriceUsd: finalPriceUsd,
      stakeUsd: pos.stakeUsd,
      stakeSol: pos.stakeSol,
      pnlPercent: Number(finalPnlPercent.toFixed(2)),
      pnlUsd: Number(finalPnlUsd.toFixed(2)),
      pnlSol: Number(finalPnlSol.toFixed(4)),
      exitReason: reason,
      dryRun: !isRealLane,
      isRealTrade: isRealLane,
      reclaimRentDone: false,
      ...policyAudit,
      priceSnapshots: pos.priceSnapshots || [],
      distributionWaitSeconds: pos.distributionWaitSeconds || 0,
      entryClassification: pos.entryClassification || '⚡ INSTANT (0s)',
      ...(simRouterPnlPercent !== undefined ? {
        simRouterStakeUsd,
        simRouterEntryPriceUsd,
        simRouterExitPriceUsd,
        simRouterPnlPercent: Number(simRouterPnlPercent.toFixed(2)),
        simRouterPnlUsd: Number((simRouterPnlUsd || 0).toFixed(2)),
      } : {}),
    };

    if (laneId === 'lane5') {
      record.behaviorOutcome = classifyOutcome(record);
      this.behaviorHistory.observe(record);
      this.reentryHistory.observe(record);
    }

    // Update Statistik Lane Masing-Masing
    lane.totalTrades++;
    if (finalPnlPercent > 0) {
      lane.wins++;
    } else {
      lane.losses++;
    }
    lane.winRate = Math.round((lane.wins / lane.totalTrades) * 100);
    lane.realizedPnl = Number((lane.realizedPnl + finalPnlUsd).toFixed(2));
    lane.availableCash = Number(Math.max(0, lane.availableCash + pos.stakeUsd + finalPnlUsd).toFixed(2));
    if (!lane.openPosition) {
      lane.investedCash = 0;
    }
    lane.closedTrades.unshift(record);

    // Jika semua lane & detached positions untuk mint ini sudah selesai, lanjut pantau di Shadow Watch via WS hingga LP ditarik
    const stillOpenElsewhere =
      Object.values(this.lanes).some((l) => l.openPosition?.mint === pos.mint) ||
      this.detachedPositions.some((d) => d.mint === pos.mint);
    const reentryCandidate = laneId === 'lane5'
      ? createReentryCandidate(record, pos, readReentryConfig(this.dataDir), this.reentryHistory) : null;
    if ((reentryCandidate || shouldStartPostExitShadow({ reason, pnlPercent: finalPnlPercent, exitPriceUsd: finalPriceUsd,
      isRealTrade: isRealLane, laneId, stillOpenElsewhere })) && !this.shadowRejectedWatches.has(pos.mint)) {
      this.startShadowRejectedWatch({
        mint: pos.mint,
        symbol: pos.symbol,
        poolCreatedAtMs: pos.poolCreatedAtMs || pos.entryTime,
        rejectReason: POST_EXIT_SHADOW,
        originEntryAtMs: pos.entryTime,
        initLpPct: this.wsPoolTrackers.get(pos.mint)?.initLpPct || 0,
        tracker: this.wsPoolTrackers.get(pos.mint),
        firstPriceUsdRef: pos.entryPriceUsd,
        reentry: reentryCandidate,
      });
      this.logActivity(`👁️ [POST-EXIT SHADOW] Paper/exit ${pos.symbol} (${pos.mint.slice(0, 8)}...) — WS berlanjut sampai pool mati / Dev atau Lead masuk token lain; AMM tiap ${SHADOW_AMM_POLL_MS / 1000}s.`);
    }

    const sign = finalPnlPercent >= 0 ? '+' : '';
    this.logActivity(`🏁 [${def.name} CLOSED] ${pos.symbol} | Reason: ${reason} | Durasi: ${elapsedSec}s | PnL: ${sign}${finalPnlPercent.toFixed(1)}% (${sign}$${finalPnlUsd.toFixed(2)} USD) | Entry: ${pos.entryClassification || '⚡ INSTANT (0s)'}`, laneId);

    try {
      appendFileSync(join(this.dataDir, 'trades.jsonl'), JSON.stringify(record) + '\n', 'utf8');
    } catch {}

    this.persistMultiLaneState();
    if (laneId === 'lane5') {
      this.guardStore.exit(record);
      const watch = this.shadowRejectedWatches.get(pos.mint);
      if (watch && (watch.rejectReason === POST_EXIT_SHADOW || reentryCandidate)) {
        if (reentryCandidate && watch.rejectReason !== POST_EXIT_SHADOW) {
          watch.rejectReason = POST_EXIT_SHADOW;
          watch.originEntryAtMs = pos.entryTime;
          if (watch.timer) clearTimeout(watch.timer);
          watch.timer = null;
        }
        watch.reentry = reentryCandidate;
        // A new parent requires a new post-exit price; do not reuse an old peak.
        watch.reentryPriceUsd = undefined;
        this.persistShadowState(true);
      }
      if (record.pnlPercent <= -99 && this.guardStore.config.enabled) this.logActivity(`🛡️ [ADAPTIVE GUARD ARMED] Rugpull ${record.symbol} (${record.mint.slice(0,8)}): entry berikutnya dibatasi ${this.guardStore.config.postRugSeconds}s`, laneId);
      this.triggerAutoPromoteAsync(`POST_TRADE:${pos.symbol}`);
    }

    // Reclaim Rent HANYA jika real sell benar-benar SUKSES atau memang rugpull (-100%) — JANGAN PERNAH burn token yang gagal terjual!
    // Hanya cek posisi REAL lain yang masih memegang mint ini (abaikan lane DRY-RUN seperti Lane 2 agar auto-reclaim tidak ter-skip)
    const mintStillHeldReal =
      Object.values(this.lanes).some((l) => l.openPosition?.mint === pos.mint && l.openPosition.isRealBuy) ||
      this.detachedPositions.some((p) => p.mint === pos.mint && p.isRealBuy);
    if (!mintStillHeldReal && isRealLane && (this.settings.autoReclaimRent || pos.isRealBuy)) {
      const allowBurn = realSellSucceeded || finalPnlPercent <= -99;
      if (allowBurn) {
        this.reclaimTokenRentAsync(pos.mint, wallet, pos.symbol, true);
      } else {
        this.logActivity(`⚠️ [BURN DIBATALKAN] Real Sell ${pos.symbol} GAGAL — token TIDAK dibakar agar tidak hangus!`, laneId);
      }
    }
  }

  private async syncRealTokenBalanceAfterBuy(wallet: string, mint: string): Promise<void> {
    const delays = [1500, 2000, 2500];
    for (const ms of delays) {
      await new Promise((r) => setTimeout(r, ms));
      const realBal = await this.fetchRealTokenBalanceRaw(wallet, mint);
      if (realBal && realBal !== '0') {
        let updated = false;
        for (const lane of Object.values(this.lanes)) {
          const p = lane.openPosition;
          if (p && p.mint === mint && p.isRealBuy) {
            p.rawBaseUnits = realBal;
            p.tokenAmount = Number(realBal) / 10 ** p.decimals;
            p.realBalanceSynced = true;
            updated = true;
          }
        }
        for (const dPos of this.detachedPositions) {
          if (dPos.mint === mint && dPos.isRealBuy) {
            dPos.rawBaseUnits = realBal;
            dPos.tokenAmount = Number(realBal) / 10 ** dPos.decimals;
            dPos.realBalanceSynced = true;
            updated = true;
          }
        }
        if (updated) {
          this.logActivity(`✅ [REAL BALANCE SYNC] Saldo riil on-chain ${mint.slice(0, 8)}... tersimpan (${realBal} base units) — 0ms delay saat sell!`);
        }
        return;
      }
    }
  }

  private async fetchRealTokenBalanceRaw(wallet: string, mint: string): Promise<string | null> {
    const rpcUrls = [getSolanaRpcUrl(), 'https://solana-rpc.publicnode.com'];
    for (const url of rpcUrls) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'getTokenAccountsByOwner',
            params: [wallet, { mint }, { encoding: 'jsonParsed', commitment: 'confirmed' }],
          }),
          signal: AbortSignal.timeout(3000),
        });
        const j: any = await res.json();
        const accounts = j?.result?.value || [];
        let total = 0n;
        for (const acc of accounts) {
          const amt = acc?.account?.data?.parsed?.info?.tokenAmount?.amount;
          if (amt) total += BigInt(amt);
        }
        if (total > 0n) return total.toString();
      } catch {}
    }
    return null;
  }

  private async reclaimTokenRentAsync(mint: string, wallet: string, symbol: string, allowBurn: boolean = false): Promise<void> {
    try {
      this.logActivity(`♻️ [RENT RECLAIM] Memulai reclaim rent untuk akun token ${symbol} (${mint.slice(0, 8)}...)...`);
      setTimeout(async () => {
        try {
          const reclaim = await reclaimRentForMint(mint, wallet);
          if (reclaim.ok && reclaim.reclaimedSol > 0) {
            this.logActivity(`♻️ [RENT RECLAIM SUCCESS] Berhasil me-reclaim +${reclaim.reclaimedSol.toFixed(4)} SOL dari akun kosong ${symbol}!`);
          } else if (allowBurn) {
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

  public async stop(): Promise<void> {
    if (!this.isRunning) return;
    this.isRunning = false;
    this.pumpSwapPaper?.stop();
    for (const audit of this.pendingAdaptiveEntries.values()) {
      if (audit.enteredAtMs || audit.phase === 'CANCELLED') continue;
      audit.phase = 'CANCELLED';
      audit.reason = 'RUNNER_STOPPED';
      this.recordAdaptiveEntryWait({ ...audit, recordedAtMs: Date.now() });
    }

    if (this.pollIntervalTimer) clearInterval(this.pollIntervalTimer);
    if (this.positionMonitorTimer) clearInterval(this.positionMonitorTimer);
    for (const timer of this.priceSnapshotTimers.values()) clearInterval(timer);
    this.priceSnapshotTimers.clear();
    if (this.walletCheckTimer) clearInterval(this.walletCheckTimer);
    if (this.onceTimeoutTimer) clearTimeout(this.onceTimeoutTimer);
    if (this.settingsWatcherTimer) clearInterval(this.settingsWatcherTimer);
    if (this.tabReloadTimer) clearInterval(this.tabReloadTimer);
    if (this.rpcWsPingTimer) clearInterval(this.rpcWsPingTimer);

    this.persistShadowState(true);
    for (const watch of this.shadowRejectedWatches.values()) {
      if (watch.timer) clearTimeout(watch.timer);
      if (watch.ammPoller) clearInterval(watch.ammPoller);
    }

    if (this.rpcWs) {
      try { this.rpcWs.terminate(); } catch {}
      this.rpcWs = null;
    }

    for (const [laneId, lane] of Object.entries(this.lanes)) {
      if (lane.openPosition) {
        await this.closeLanePosition(laneId, 'RUNNER_SHUTDOWN');
      }
    }
    for (const dPos of [...this.detachedPositions]) {
      await this.closeDetachedPosition(dPos, 'RUNNER_SHUTDOWN');
    }

    if (this.browser) {
      try {
        await this.browser.close();
      } catch {}
    }

    if (this.proxyWss) {
      try { this.proxyWss.close(); } catch {}
      this.proxyWss = null;
    }
    if (this.proxyServer) {
      try { this.proxyServer.close(); } catch {}
      this.proxyServer = null;
    }

    this.logActivity(`🛑 Flash Syndicate Multi-Lane Runner berhenti.`);
  }
}

// CLI Entrypoint
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run') ? true : (args.includes('--real') ? false : undefined);
  const onceArg = args.find((a) => a.startsWith('--once='));
  const onceSeconds = onceArg ? parseInt(onceArg.split('=')[1], 10) : undefined;
  const stakeArg = args.find((a) => a.startsWith('--stake=') || a.startsWith('--stake-usd='));
  const stakeUsd = stakeArg ? parseFloat(stakeArg.split('=')[1]) : undefined;

  const runner = new FlashSyndicateRunner({
    dryRun,
    onceSeconds,
    stakeUsd,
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
