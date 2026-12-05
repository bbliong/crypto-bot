#!/usr/bin/env node
/**
 * Helper untuk Evaluasi & Update Kebijakan Lane 5 (AI Adaptive Regime).
 *
 * Commands:
 *   node scripts/adaptive-lane-helper.mjs report   -> Cetak ringkasan metrik live 15m/30m/15-trade terakhir
 *   node scripts/adaptive-lane-helper.mjs apply '<json>' -> Simpan flash-adaptive-policy.json + log history
 */

import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getSolanaRpcUrl } from './solana-rpc-config.mjs';
import { buildFullTradeTimeline, simulatePolicyOnTrades } from './flash-adaptive-simulation.mjs';
import { storedFlashTrades, guardConfig, bootstrapGuardState } from './flash-adaptive-guards.mjs';
import { selectAdaptiveHistory } from './flash-adaptive-history.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const FLASH_DIR = join(ROOT, 'data', 'follower-flash');
const HIER_FILE = join(ROOT, 'data', 'syndicate-hierarchy', 'state.json');
const TRADES_FILE = join(FLASH_DIR, 'trades.jsonl');
const REJECTED_FILE = join(FLASH_DIR, 'rejected-watches.jsonl');
const ACTIVITY_LOG_FILE = join(FLASH_DIR, 'activity.log');
const POLICY_FILE = join(FLASH_DIR, 'flash-adaptive-policy.json');
const HISTORY_FILE = join(FLASH_DIR, 'adaptive-policy-history.jsonl');
const SETTINGS_FILE = join(FLASH_DIR, 'flash-settings.json');
const WALLET_FILE = join(FLASH_DIR, 'flash-wallet.json');

const WSOL_MINT = 'So11111111111111111111111111111111111111112';
const LEAD_MM_ADDR = 'F393sG5z8sjAWMTehMnpPizNKfkTYMoieXuYQRwrXyUk';
const SNIPER_ADDR = '3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34';

function detectProgramLabels(logs) {
  const joined = (logs || []).join(' ');
  const progs = [];
  if (joined.includes('pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA')) progs.push('PumpSwap');
  if (joined.includes('cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG')) progs.push('Meteora_DAMM_v2');
  if (joined.includes('dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN')) progs.push('Meteora_VirtualPool');
  if (joined.includes('6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P')) progs.push('PumpFun_Bonding');
  if (joined.includes('675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8')) progs.push('Raydium_AMM');
  if (joined.includes('RemoveAllLiquidity') || joined.includes('RemoveLiquidity')) progs.push('REMOVE_LIQ');
  if (joined.includes('Instruction: Withdraw')) progs.push('WITHDRAW');
  return progs;
}

async function rpcPost(method, params) {
  const endpoints = ['https://solana-rpc.publicnode.com', getSolanaRpcUrl(ROOT)];
  for (const url of endpoints) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(3500),
      });
      if (!res.ok) continue;
      const data = await res.json();
      if (data && !data.error) return data.result;
    } catch {}
  }
  return null;
}

function parseActivityLogSignals() {
  if (!existsSync(ACTIVITY_LOG_FILE)) return { poolTooOld: [], gateRejects: [], rpcTriggers: [], wsConfirmed: [] };
  const lines = readFileSync(ACTIVITY_LOG_FILE, 'utf8').trim().split('\n').filter(Boolean).slice(-600);
  const poolTooOld = [];
  const gateRejects = [];
  const rpcTriggers = [];
  const wsConfirmed = [];
  for (const line of lines) {
    if (line.includes('[POOL TOO OLD]')) {
      const timeMatch = line.match(/^\[([^\]]+)\]/);
      const symMatch = line.match(/\[POOL TOO OLD\]\s+([^\s(]+)\s+\(([^)]+)\)/);
      const ageMatch = line.match(/(\d+(?:\.\d+)?)s.*batas\s+(\d+(?:\.\d+)?)s/);
      poolTooOld.push({
        time: timeMatch ? timeMatch[1] : null,
        sym: symMatch ? symMatch[1] : 'UNKNOWN',
        mintPrefix: symMatch ? symMatch[2] : null,
        ageSec: ageMatch ? Number(ageMatch[1]) : null,
        limitSec: ageMatch ? Number(ageMatch[2]) : null,
        raw: line,
      });
    } else if (
      line.includes('[PRE-ENTRY SECURITY REJECT]') ||
      line.includes('[LOW INIT LP REJECT]') ||
      line.includes('[WS TICK GATE REJECT') ||
      line.includes('[WS GATE TIMEOUT') ||
      line.includes('[LANE 5 SKIP]')
    ) {
      gateRejects.push(line);
    } else if (line.includes('Mint Terdeteksi:')) {
      rpcTriggers.push(line);
    } else if (line.includes('[WS BUNDLER CONFIRMED')) {
      wsConfirmed.push(line);
    }
  }
  return {
    poolTooOld: poolTooOld.slice(-10),
    gateRejects: gateRejects.slice(-12),
    rpcTriggers: rpcTriggers.slice(-8),
    wsConfirmed: wsConfirmed.slice(-8),
  };
}

async function probeWalletActivity(addr, label, sampleTxCount = 2) {
  if (!addr) return null;
  const sigs = await rpcPost('getSignaturesForAddress', [addr, { limit: 8 }]);
  if (!Array.isArray(sigs) || !sigs.length) return { addr, label, lastTxWib: null, recentTxsCount: 0, activeMints: [], programs: [] };
  const validSigs = sigs.filter((s) => !s.err);
  const newest = sigs[0];
  const lastTxWib = newest?.blockTime ? fmtWib(Number(newest.blockTime) * 1000) : null;
  const idleMinutes = newest?.blockTime ? Math.max(0, Math.round((Date.now() / 1000 - Number(newest.blockTime)) / 60)) : null;

  const mintSet = new Set();
  const progSet = new Set();
  const txSamples = await Promise.all(
    validSigs.slice(0, sampleTxCount).map((s) =>
      rpcPost('getTransaction', [s.signature, { maxSupportedTransactionVersion: 0 }])
    )
  );
  for (const tx of txSamples) {
    if (!tx) continue;
    for (const p of detectProgramLabels(tx.meta?.logMessages)) progSet.add(p);
    for (const b of tx.meta?.postTokenBalances || []) {
      if (b.mint && b.mint !== WSOL_MINT) mintSet.add(b.mint);
    }
  }
  return {
    addr,
    label,
    lastTxWib,
    idleMinutes,
    recentTxsCount: sigs.length,
    activeMints: [...mintSet],
    programs: [...progSet],
  };
}

async function collectDeepPatternForensics(hierarchy) {
  const logSignals = parseActivityLogSignals();
  const activeDevAddr = hierarchy?.summary?.activeDev?.addr || null;
  const [leadProbe, sniperProbe, devProbe] = await Promise.all([
    probeWalletActivity(LEAD_MM_ADDR, 'Lead MM Anchor (F393sG5z)', 3),
    probeWalletActivity(SNIPER_ADDR, 'Sniper / Ex-Whale (3azG8rmt)', 2),
    activeDevAddr ? probeWalletActivity(activeDevAddr, hierarchy?.summary?.activeDev?.label || 'Active Dev', 1) : Promise.resolve(null),
  ]);

  const discoveredMints = [...new Set([
    ...(leadProbe?.activeMints || []),
    ...(sniperProbe?.activeMints || []),
    ...(devProbe?.activeMints || []),
  ])].slice(0, 4);

  const dexTokens = (await Promise.all(
    discoveredMints.map(async (mint) => {
      try {
        const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${mint}`, { signal: AbortSignal.timeout(3000) });
        if (!res.ok) return null;
        const data = await res.json();
        const pair = data?.pairs?.[0];
        if (!pair) return { mint, status: 'NOT_INDEXED_YET' };
        return {
          mint,
          sym: pair.baseToken?.symbol || null,
          name: pair.baseToken?.name || null,
          dexId: pair.dexId || null,
          pairCreatedWib: pair.pairCreatedAt ? fmtWib(Number(pair.pairCreatedAt)) : null,
          fdvUsd: pair.fdv ?? null,
          liquidityUsd: pair.liquidity?.usd ?? null,
          liquiditySol: pair.liquidity?.quote ?? null,
          vol24hUsd: pair.volume?.h24 ? Math.round(pair.volume.h24) : null,
          buys24h: pair.txns?.h24?.buys ?? null,
          sells24h: pair.txns?.h24?.sells ?? null,
        };
      } catch {
        return null;
      }
    })
  )).filter(Boolean);

  const activeDexes = [...new Set(dexTokens.map((d) => d.dexId).filter(Boolean))];
  const exWhaleInjections = (hierarchy?.alerts || [])
    .filter((a) => a.code === 'EX_WHALE_RELAYER_WAKEUP')
    .slice(0, 5)
    .map((a) => a.timeWib);

  const shiftFlags = [];
  if (activeDexes.includes('pumpswap') || leadProbe?.programs?.includes('PumpSwap')) {
    shiftFlags.push('PUMPSWAP_ACTIVE: Lead MM/Sniper bertransaksi aktif di DEX PumpSwap');
  }
  if (activeDexes.includes('meteora') || leadProbe?.programs?.includes('Meteora_DAMM_v2')) {
    shiftFlags.push('METEORA_DAMM_ACTIVE: Aktivitas Meteora DAMM v2 terdeteksi');
  }
  if (logSignals.poolTooOld.length > 0) {
    shiftFlags.push(`POOL_TOO_OLD_EVENTS (${logSignals.poolTooOld.length}x di tail log, terakhir: ${logSignals.poolTooOld[logSignals.poolTooOld.length - 1].sym} @${logSignals.poolTooOld[logSignals.poolTooOld.length - 1].ageSec}s)`);
  }
  if ((hierarchy?.summary?.activeDev?.launches30m || 0) === 0 && (hierarchy?.summary?.activeLead?.txs30m || 0) >= 15) {
    shiftFlags.push('OFF_DEV_GENESIS_ACTIVITY: Dev launches30m=0 tetapi Lead MM sangat aktif trading (cek activeTokens)');
  }

  return {
    shiftFlags,
    activeDexes,
    exWhaleRecentInjectionsWib: exWhaleInjections,
    walletProbes: { leadMm: leadProbe, sniper: sniperProbe, activeDev: devProbe },
    activeTokensLiveDex: dexTokens,
    activityLogSignals: logSignals,
  };
}

function fmtWib(ms) {
  return new Date(ms + 7 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19);
}

function readJsonl(path, limit = 0) {
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, 'utf8').trim().split('\n').filter(Boolean);
  const sliced = limit > 0 ? lines.slice(-limit) : lines;
  return sliced.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

function summarizeLane(list) {
  if (!list.length) return { count: 0 };
  const wins = list.filter((t) => t.pnlPercent > 0).length;
  const rugs = list.filter((t) => t.pnlPercent <= -90 || /RUG/i.test(t.exitReason || '')).length;
  const tp = list.filter((t) => t.exitReason === 'TAKE_PROFIT').length;
  const lpRem = list.filter((t) => /LP_REMOVE|REAL_SELL_FAILED/i.test(t.exitReason || '')).length;
  const stall = list.filter((t) => t.exitReason === 'MOMENTUM_STALL_4S').length;
  const trail = list.filter((t) => t.exitReason === 'TRAILING_STOP').length;
  const sumPct = +list.reduce((a, b) => a + (b.pnlPercent || 0), 0).toFixed(2);
  const avgHold = +(list.reduce((a, b) => a + (b.elapsedSeconds || 0), 0) / list.length).toFixed(1);
  const avgPoolAge = +(list.reduce((a, b) => a + (b.elapsedSeconds || 0) + (b.distributionWaitSeconds || 0), 0) / list.length).toFixed(1);
  return { count: list.length, wins, rugs, tp, lpRem, stall, trail, sumPct, avgHold, avgPoolAge };
}

function isDecoyMismatchTrade(t) {
  if (t.simRouterEntryPriceUsd && t.entryPriceUsd && (t.entryPriceUsd / t.simRouterEntryPriceUsd > 1.25)) return true;
  if (t.pnlPercent <= -25 && t.elapsedSeconds <= 6 && t.simRouterPnlPercent != null && t.simRouterPnlPercent > -10) return true;
  return false;
}

function computeRollingBacktest(trades, allShadows, postShadowsLast10) {
  const history = storedFlashTrades(FLASH_DIR).filter(t => t.laneId === 'lane5');
  const nowMs = Date.now();
  const rawSample = selectAdaptiveHistory(history, { nowMs }).selected;
  const decoyMismatchSample = rawSample.filter(isDecoyMismatchTrade).length;
  const { selected: cleanRecent, historySelection } = selectAdaptiveHistory(history, {
    nowMs, eligible: t => !isDecoyMismatchTrade(t),
  });
  if (!cleanRecent.length) return { count: 0, sampleSizeClean: 0, historySelection };
  const firstEntry = cleanRecent[0].entryTime;
  const lastEntry = cleanRecent.at(-1).entryTime;
  const prefix = history.filter(t => t.entryTime < firstEntry);
  const initialGuardState = bootstrapGuardState(prefix, firstEntry);
  const selectedKeys = new Set(cleanRecent.map(t => t.mint + ':' + t.entryTime));
  const replayItems = history.filter(t => firstEntry <= t.entryTime && t.entryTime <= lastEntry).map(t => {
    const shadow = allShadows.find(s => s.mint === t.mint && s.poolCreatedAtMs <= t.entryTime);
    const poolStart = t.poolCreatedAtMs || shadow?.poolCreatedAtMs;
    return { trade: t, ...buildFullTradeTimeline(t, allShadows),
      poolAgeAtEntrySec: poolStart ? Math.max(0,(t.entryTime-poolStart)/1000) : 0,
      fixedOutcome: !selectedKeys.has(t.mint + ':' + t.entryTime) };
  });
  const stitched = replayItems.filter(item => !item.fixedOutcome);
  const simulationContext = { guardConfig: guardConfig(FLASH_DIR), initialGuardState,
    initialPendingExits: prefix.filter(t => t.exitTime >= firstEntry) };
  const simulate = cfg => simulatePolicyOnTrades(replayItems, { ...cfg, ...simulationContext });
  const matchedShadowCount = stitched.filter((x) => x.shadowMatched).length;

  const peaks = stitched.map((x) => x.fullPeakPct).sort((a, b) => a - b);
  const rugsUnder220s = stitched.filter((x) => x.rugSec != null && x.rugSec < 220).length;
  const reached100Pct = peaks.filter((p) => p >= 100).length;
  const medianPeakPct = +peaks[Math.floor(peaks.length / 2)].toFixed(1);

  const tpGrid = [60, 75, 90, 100, 120, 140, 160, 180, 200, 240];
  const maxHoldGrid = [60, 90, 105, 120, 150, 180, 210, 240, 270, 300, 360, 450];
  const trailGrid = [[0, 0], [30, 10], [35, 12], [45, 15], [60, 18], [80, 20], [100, 22]];
  const slGrid = [-15, -20, -25];

  const allResults = [];
  for (const tp of tpGrid) {
    for (const maxHold of maxHoldGrid) {
      for (const [trailTrig, trailDist] of trailGrid) {
        if (trailTrig > 0 && trailTrig >= tp) continue;
        for (const sl of slGrid) {
          const maxPoolAge = maxHold + 40;
          const res = simulate({ tp, trailTrig, trailDist, maxHold, maxPoolAge, sl });
          if (res.valid) allResults.push(res);
        }
      }
    }
  }

  // Deduplicate identical outcome signatures (sumPct|wins|rugs) keeping tightest/safest risk profile
  const bySignature = new Map();
  for (const r of allResults) {
    const sig = `${r.sumPct}|${r.wins}|${r.rugs}`;
    const prev = bySignature.get(sig);
    if (!prev) {
      bySignature.set(sig, r);
    } else {
      // Prefer shorter maxHold, tighter SL (higher number e.g. -15 > -20), lower TP
      const rHold = r.params.hardTimeoutSeconds;
      const pHold = prev.params.hardTimeoutSeconds;
      if (
        rHold < pHold ||
        (rHold === pHold && r.params.stopLossPercent > prev.params.stopLossPercent) ||
        (rHold === pHold && r.params.stopLossPercent === prev.params.stopLossPercent && r.params.tpPercent < prev.params.tpPercent)
      ) {
        bySignature.set(sig, r);
      }
    }
  }

  const ranked = Array.from(bySignature.values()).sort((a, b) => {
    if (b.sumPct !== a.sumPct) return b.sumPct - a.sumPct;
    if (a.rugs !== b.rugs) return a.rugs - b.rugs;
    if (b.wins !== a.wins) return b.wins - a.wins;
    return a.params.hardTimeoutSeconds - b.params.hardTimeoutSeconds;
  });

  const top5Candidates = ranked.slice(0, 5).map((r, idx) => {
    const p = r.params;
    const trailStr = p.trailingTriggerPercent > 0 ? `TR${p.trailingTriggerPercent}_${p.trailingDistancePercent}` : 'NOTRAIL';
    const label = `DYN_TOP${idx + 1}_TP${p.tpPercent}_${trailStr}_TO${p.hardTimeoutSeconds}_SL${Math.abs(p.stopLossPercent)}`;
    return {
      rank: idx + 1,
      label,
      sumPct: r.sumPct,
      wins: r.wins,
      rugs: r.rugs,
      count: r.count,
      avgHoldSec: r.avgHoldSec,
      params: r.params,
    };
  });

  const legacyPresets = {
    SHORT_CYCLE_RUNNER: simulate({ tp: 100, trailTrig: 35, trailDist: 12, maxHold: 105, maxPoolAge: 145, sl: -20 }),
    SCALP_TIGHT: simulate({ tp: 75, trailTrig: 30, trailDist: 10, maxHold: 95, maxPoolAge: 130, sl: -20 }),
    DEFENSIVE_RUNNER: simulate({ tp: 120, trailTrig: 45, trailDist: 15, maxHold: 180, maxPoolAge: 210, sl: -20 }),
    EXTENDED_RUNNER: simulate({ tp: 150, trailTrig: 0, trailDist: 0, maxHold: 295, maxPoolAge: 315, sl: -25 }),
  };

  const sampleMints = new Set(cleanRecent.map(t => t.mint));
  const shadowOver120 = allShadows.filter((r) => sampleMints.has(r.mint) && Number(r.peakGainPct || 0) >= 120 && (r.removedAtSec == null || r.removedAtSec >= 300)).length;
  const { selected: promoted, reason: promotedReason } = selectPromotedCandidate(top5Candidates, rugsUnder220s);

  return {
    timelineMode: 'IN_TRADE_PLUS_POST_EXIT_SHADOW_GUARDED',
    guardConfig: simulationContext.guardConfig,
    evaluatorVersion: 3,
    historySelection,
    sampleSizeClean: cleanRecent.length,
    matchedShadowCount,
    decoyMismatchSample,
    decoyMismatchLast12: decoyMismatchSample, // Compatibility alias; sample is now <=6 tokens.
    rugsUnder220s,
    reached100Pct,
    medianPeakPct,
    shadowSurvivedOver120Count: shadowOver120,
    recommendedRegime: promoted?.label ?? null,
    recommendedParams: promoted?.params ?? null,
    promotedSelectionReason: promotedReason,
    top5Candidates,
    legacyPresets,
  };
}

/**
 * Pilih kandidat ter-promote dari Top-5 berdasarkan rule AGENTS.md:
 * default #1 (profit sampel <=6 token terbesar), dengan safety check >=2 rug <220s.
 */
function selectPromotedCandidate(top5Candidates, rugsUnder220s) {
  const best = top5Candidates[0];
  if (!best) return { selected: null, reason: 'NO_CANDIDATES' };
  if (rugsUnder220s >= 2 && (best.rugs > 0 || best.params.hardTimeoutSeconds > 240)) {
    const safeCand =
      top5Candidates.find((c) => c.rugs === 0 && c.params.hardTimeoutSeconds <= 240) ||
      top5Candidates.find((c) => c.rugs === 0);
    if (safeCand && safeCand.rank !== 1) {
      return {
        selected: safeCand,
        reason: `SAFETY_OVERRIDE_FROM_#1_TO_#${safeCand.rank} (rugsUnder220s=${rugsUnder220s})`,
      };
    }
  }
  return { selected: best, reason: 'TOP1_DEFAULT' };
}

function checkManualLock() {
  const path = join(FLASH_DIR, 'adaptive-manual-lock.json');
  let message;
  try {
    if (JSON.parse(readFileSync(path, 'utf8'))?.locked !== true) return;
    message = 'locked=true';
  } catch (error) {
    if (error.code === 'ENOENT') return;
    message = 'gagal membaca lock: ' + error.message;
  }
  console.error(`[ADAPTIVE MANUAL LOCK] ${cmd} ditolak (${message}). Policy dan history tidak ditulis.`);
  process.exit(2);
}

/** Simpan policy Lane 5 ke disk + catat audit history. */
function applyPolicyUpdate(payload) {
  const now = Date.now();
  const prev = existsSync(POLICY_FILE) ? JSON.parse(readFileSync(POLICY_FILE, 'utf8')) : {};
  const next = {
    ...prev,
    ...payload,
    updatedAtMs: now,
    updatedAtWib: fmtWib(now),
    nextReviewWib: fmtWib(now + 15 * 60 * 1000),
    updatedBy: payload.updatedBy || 'Antigravity AI (15m Adaptive Supervisor)',
  };
  checkManualLock();
  writeFileSync(POLICY_FILE, JSON.stringify(next, null, 2) + '\n', 'utf8');
  appendFileSync(HISTORY_FILE, JSON.stringify({
    regime: next.regime,
    updatedAtMs: next.updatedAtMs,
    updatedAtWib: next.updatedAtWib,
    nextReviewWib: next.nextReviewWib,
    updatedBy: next.updatedBy,
    pauseEntries: next.pauseEntries,
    allowNoDevStale: next.allowNoDevStale,
    enableStall4sGuard: next.enableStall4sGuard,
    wsGateMaxPoolAgeSeconds: next.wsGateMaxPoolAgeSeconds,
    zeroLagMinBundlerDumpUsd: next.zeroLagMinBundlerDumpUsd,
    ignorePartialRemoveMinSol: next.ignorePartialRemoveMinSol,
    tpPercent: next.tpPercent,
    trailingTriggerPercent: next.trailingTriggerPercent,
    trailingDistancePercent: next.trailingDistancePercent,
    hardTimeoutSeconds: next.hardTimeoutSeconds,
    maxPoolAgeSeconds: next.maxPoolAgeSeconds,
    stopLossPercent: next.stopLossPercent,
    evaluationHistory: next.evaluationHistory,
    reason: next.reason,
    planSummary: next.planSummary,
  }) + '\n', 'utf8');
  return next;
}

const cmd = process.argv[2] || 'report';

if (cmd === 'report') {
  const now = Date.now();
  const trades = readJsonl(TRADES_FILE);
  const cutoff15m = now - 15 * 60 * 1000;
  const cutoff60m = now - 60 * 60 * 1000;
  const cutoff3h = now - 3 * 3600 * 1000;

  const byLaneLast15 = {};
  const byLane15m = {};
  const byLane60m = {};
  const byLane3h = {};
  for (const lid of ['lane1', 'lane2', 'lane3', 'lane4', 'lane5']) {
    const lTrades = trades.filter((t) => t.laneId === lid);
    byLaneLast15[lid] = summarizeLane(lTrades.slice(-15));
    byLane15m[lid] = summarizeLane(lTrades.filter((t) => t.entryTime >= cutoff15m));
    byLane60m[lid] = summarizeLane(lTrades.filter((t) => t.entryTime >= cutoff60m));
    byLane3h[lid] = summarizeLane(lTrades.filter((t) => t.entryTime >= cutoff3h));
  }

  const l4_3h = trades.filter((t) => t.laneId === 'lane4' && t.entryTime >= cutoff3h);
  const reasons3h = {};
  for (const t of l4_3h) {
    reasons3h[t.exitReason] = (reasons3h[t.exitReason] || 0) + 1;
  }
  const l5_3h = trades.filter((t) => t.laneId === 'lane5' && t.entryTime >= cutoff3h);
  const reasons3hL5 = {};
  for (const t of l5_3h) {
    reasons3hL5[t.exitReason] = (reasons3hL5[t.exitReason] || 0) + 1;
  }

  const allRwRecent = readJsonl(REJECTED_FILE, 400);
  const rwTs = (r) => r.finalizedAtMs || r.rejectedAtMs || r.poolCreatedAtMs || r.savedAt || r.startedAt || 0;
  const rej60m = allRwRecent.filter((r) => rwTs(r) >= cutoff60m && r.rejectReason !== 'POST_EXIT_SHADOW');
  const allShadows = allRwRecent.filter((r) => r.rejectReason === 'POST_EXIT_SHADOW');
  const postShadows60m = allShadows.filter((r) => rwTs(r) >= cutoff60m);
  const postShadowsLast10 = allShadows.slice(-10);

  const summarizeShadows = (list) => {
    if (!list.length) return { count: 0 };
    const remSecs = list.map((r) => r.removedAtSec).filter((x) => typeof x === 'number').sort((a, b) => a - b);
    const peaks = list.map((r) => Number(r.peakGainPct || 0));
    return {
      count: list.length,
      removedCount: remSecs.length,
      survived300sCount: remSecs.filter((s) => s >= 300).length,
      fastRugUnder100sCount: remSecs.filter((s) => s < 100).length,
      minRemovedAtSec: remSecs.length ? remSecs[0] : null,
      medianRemovedAtSec: remSecs.length ? remSecs[Math.floor(remSecs.length / 2)] : null,
      avgPeakGainPct: +(peaks.reduce((a, b) => a + b, 0) / list.length).toFixed(1),
    };
  };

  const hierarchy = existsSync(HIER_FILE) ? JSON.parse(readFileSync(HIER_FILE, 'utf8')) : null;
  const currentPolicy = existsSync(POLICY_FILE) ? JSON.parse(readFileSync(POLICY_FILE, 'utf8')) : null;
  const settings = existsSync(SETTINGS_FILE) ? JSON.parse(readFileSync(SETTINGS_FILE, 'utf8')) : null;
  const wallet = existsSync(WALLET_FILE) ? JSON.parse(readFileSync(WALLET_FILE, 'utf8')) : null;
  const deepPatternForensics = await collectDeepPatternForensics(hierarchy).catch((err) => ({ error: err?.message || 'FORENSIC_ERROR' }));
  const rollingBacktest = computeRollingBacktest(trades, allShadows, postShadowsLast10);

  console.log(JSON.stringify({
    nowWib: fmtWib(now),
    settings: settings ? { dryRun: settings.dryRun, activeRealLane: settings.activeRealLane, stakeUsd: settings.stakeUsd, realBuysCount: settings.realBuysCount } : null,
    wallet: wallet ? { balanceSol: wallet.balanceSol, emptyAccountsCount: wallet.emptyAccountsCount, sessionReady: wallet.sessionReady } : null,
    currentPolicy,
    rollingBacktest,
    laneComparisonAll: {
      lane1: summarizeLane(trades.filter((t) => t.laneId === 'lane1')),
      lane4: summarizeLane(trades.filter((t) => t.laneId === 'lane4')),
      lane5: summarizeLane(trades.filter((t) => t.laneId === 'lane5')),
    },
    last15TradesPerLane: byLaneLast15,
    last15MinTradesPerLane: byLane15m,
    last60MinTradesPerLane: byLane60m,
    last3HourTradesPerLane: byLane3h,
    last3HourExitReasonsLane4: reasons3h,
    last3HourExitReasonsLane5: reasons3hL5,
    postExitShadowSummary: {
      last60m: summarizeShadows(postShadows60m),
      last10: summarizeShadows(postShadowsLast10),
      recent: postShadowsLast10.map((r) => ({
        timeWib: fmtWib(rwTs(r)).slice(11),
        sym: r.symbol,
        end: r.endReason,
        removedAtSec: r.removedAtSec,
        peakGainPct: r.peakGainPct,
        peakAmmGainPct: r.peakAmmGainPct ?? r.peakAmmPnlPct ?? null,
      })),
    },
    recentLane4And5Trades: trades.filter((t) => t.laneId === 'lane4' || t.laneId === 'lane5').slice(-10).map((t) => ({
      timeWib: fmtWib(t.entryTime).slice(11),
      lane: t.laneId,
      sym: t.symbol,
      wait: t.distributionWaitSeconds,
      hold: t.elapsedSeconds,
      pnl: t.pnlPercent,
      reason: t.exitReason,
      real: t.isRealTrade,
    })),
    rejectedLast60m: rej60m.map((r) => ({
      timeWib: fmtWib(rwTs(r)).slice(11),
      sym: r.symbol,
      reason: r.rejectReason,
      end: r.endReason,
      lp: r.initLpPct,
      removedAtSec: r.removedAtSec,
      watchSec: r.watchDurationSec,
      peakGainPct: r.peakGainPct,
      peakAmmGainPct: r.peakAmmGainPct ?? r.peakAmmPnlPct ?? null,
      uniqBFinal: r.uniqueBuyers ?? null,
      synBundFinal: r.syndicateBundlers ?? null,
      addBuySolFinal: r.addBuySol != null ? Number(r.addBuySol.toFixed(1)) : null,
    })),
    deepPatternForensics,
    hierarchy: hierarchy ? {
      updatedAtWib: hierarchy.updatedAtWib,
      shiftStatus: hierarchy.shiftStatus,
      activeDev: hierarchy.summary?.activeDev,
      activeLead: hierarchy.summary?.activeLead,
      primaryRelayer: hierarchy.summary?.primaryRelayer,
      bundlers: hierarchy.summary?.bundlers,
      alerts: hierarchy.alerts,
    } : null,
  }, null, 2));
} else if (cmd === 'apply') {
  checkManualLock();
  const payload = JSON.parse(process.argv[3] || '{}');
  const next = applyPolicyUpdate(payload);
  console.log('✅ Applied Lane 5 adaptive policy:', next.regime, '|', next.updatedAtWib);
} else if (cmd === 'auto-promote') {
  const args = process.argv.slice(3);
  const dryRun = args.includes('--dry-run');
  if (!dryRun) checkManualLock();
  const triggerIdx = args.indexOf('--trigger');
  const triggerLabel = triggerIdx >= 0 && args[triggerIdx + 1] ? args[triggerIdx + 1] : 'POST_TRADE_AUTO';
  const trades = readJsonl(TRADES_FILE);
  const allRwRecent = readJsonl(REJECTED_FILE, 400);
  const allShadows = allRwRecent.filter((r) => r.rejectReason === 'POST_EXIT_SHADOW');
  const postShadowsLast10 = allShadows.slice(-10);
  const rb = computeRollingBacktest(trades, allShadows, postShadowsLast10);
  if (!rb?.recommendedParams || !rb.top5Candidates?.length) {
    console.error('❌ Insufficient clean trades for auto-promote');
    process.exit(1);
  }
  const winner = rb.top5Candidates.find((c) => c.label === rb.recommendedRegime) || rb.top5Candidates[0];
  const prev = existsSync(POLICY_FILE) ? JSON.parse(readFileSync(POLICY_FILE, 'utf8')) : {};
  const p = winner.params;
  const trailTxt = p.trailingTriggerPercent > 0 ? `Trail +${p.trailingTriggerPercent}%/-${p.trailingDistancePercent}%` : 'NoTrail';
  const payload = {
    regime: winner.label,
    tpPercent: p.tpPercent,
    trailingTriggerPercent: p.trailingTriggerPercent,
    trailingDistancePercent: p.trailingDistancePercent,
    hardTimeoutSeconds: p.hardTimeoutSeconds,
    maxPoolAgeSeconds: p.maxPoolAgeSeconds,
    stopLossPercent: p.stopLossPercent,
    wsGateMaxPoolAgeSeconds: Number(prev.wsGateMaxPoolAgeSeconds) || 120,
    allowNoDevStale: false,
    allowModeA: true,
    allowModeB: false,
    enableStall4sGuard: false,
    pauseEntries: false,
    zeroLagMinBundlerDumpUsd: 1000,
    ignorePartialRemoveMinSol: 15,
    evaluationHistory: rb.historySelection,
    updatedBy: `Auto-Promote (${triggerLabel})`,
    reason: `Auto-Promote [${triggerLabel}] ${rb.sampleSizeClean}/6 token; ${rb.historySelection.fallbackUsed ? 'fallback histori terakhir karena 2 jam kosong' : 'rentang 2 jam'}: ${winner.label} (${winner.sumPct >= 0 ? '+' : ''}${winner.sumPct}%, ${winner.wins}W/${winner.rugs}R, ${rb.promotedSelectionReason}).`,
    planSummary: `⚡ Auto-Promote [${triggerLabel}] · ${rb.sampleSizeClean}/6 token (${rb.historySelection.fallbackUsed ? 'fallback lama' : '2 jam'}): TP +${p.tpPercent}% · ${trailTxt} · TO ${p.hardTimeoutSeconds}s · SL ${p.stopLossPercent}% (${winner.sumPct >= 0 ? '+' : ''}${winner.sumPct}%, ${winner.wins}W/${winner.rugs}R).`,
  };
  if (dryRun) {
    console.log(JSON.stringify({ dryRun: true, historySelection: rb.historySelection, selected: winner, promotionReason: rb.promotedSelectionReason, payload }, null, 2));
  } else {
    const next = applyPolicyUpdate(payload);
    console.log(`✅ Auto-Promoted [${triggerLabel}]: ${next.regime} (${winner.sumPct >= 0 ? '+' : ''}${winner.sumPct}%, ${winner.wins}W/${winner.rugs}R) | ${next.updatedAtWib}`);
  }
} else {
  console.error('Unknown command:', cmd);
  process.exit(1);
}
