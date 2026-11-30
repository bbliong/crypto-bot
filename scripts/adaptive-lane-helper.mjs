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

function simulatePolicyOnTrades(subset, cfg) {
  let sumPct = 0;
  let wins = 0;
  let rugs = 0;
  for (const t of subset) {
    const snaps = Array.isArray(t.priceSnapshots) ? t.priceSnapshots : [];
    let peak = 0;
    let exitPnl = null;
    for (const s of snaps) {
      if (s.pnlPct > peak) peak = s.pnlPct;
      if (cfg.sl !== 0 && s.pnlPct <= cfg.sl) { exitPnl = s.pnlPct; break; }
      if (cfg.tp > 0 && s.pnlPct >= cfg.tp) { exitPnl = cfg.tp; break; }
      if (cfg.trailTrig > 0 && peak >= cfg.trailTrig && (peak - s.pnlPct) >= cfg.trailDist) {
        exitPnl = s.pnlPct;
        break;
      }
      if (cfg.maxHold > 0 && s.sec >= cfg.maxHold) {
        exitPnl = s.pnlPct;
        break;
      }
    }
    if (exitPnl === null) exitPnl = t.pnlPercent || 0;
    sumPct += exitPnl;
    if (exitPnl > 0) wins++;
    if (exitPnl <= -90) rugs++;
  }
  return {
    sumPct: +sumPct.toFixed(1),
    wins,
    rugs,
    count: subset.length,
    params: {
      tpPercent: cfg.tp,
      trailingTriggerPercent: cfg.trailTrig,
      trailingDistancePercent: cfg.trailDist,
      hardTimeoutSeconds: cfg.maxHold,
      maxPoolAgeSeconds: cfg.maxPoolAge,
      stopLossPercent: cfg.sl,
    },
  };
}

function computeRollingBacktest(trades, postShadowsLast10) {
  const l5All = trades.filter((t) => t.laneId === 'lane5');
  const last12Raw = l5All.slice(-12);
  const decoyMismatchLast12 = last12Raw.filter(isDecoyMismatchTrade).length;
  const cleanRecent = l5All.filter((t) => !isDecoyMismatchTrade(t)).slice(-12);

  if (!cleanRecent.length) return { count: 0 };

  const peaks = cleanRecent.map((t) => (t.priceSnapshots || []).reduce((m, s) => Math.max(m, s.pnlPct || 0), 0)).sort((a, b) => a - b);
  const rugsUnder220s = cleanRecent.filter((t) => t.pnlPercent <= -90 && (t.elapsedSeconds || 0) < 220).length;
  const reached100Pct = peaks.filter((p) => p >= 100).length;
  const medianPeakPct = +peaks[Math.floor(peaks.length / 2)].toFixed(1);

  const candidates = {
    SHORT_CYCLE_RUNNER: simulatePolicyOnTrades(cleanRecent, { tp: 100, trailTrig: 35, trailDist: 12, maxHold: 105, maxPoolAge: 145, sl: -20 }),
    SCALP_TIGHT: simulatePolicyOnTrades(cleanRecent, { tp: 75, trailTrig: 30, trailDist: 10, maxHold: 95, maxPoolAge: 130, sl: -20 }),
    DEFENSIVE_RUNNER: simulatePolicyOnTrades(cleanRecent, { tp: 120, trailTrig: 45, trailDist: 15, maxHold: 180, maxPoolAge: 210, sl: -20 }),
    EXTENDED_RUNNER: simulatePolicyOnTrades(cleanRecent, { tp: 150, trailTrig: 0, trailDist: 0, maxHold: 295, maxPoolAge: 315, sl: -25 }),
  };

  let bestName = 'SHORT_CYCLE_RUNNER';
  let bestSum = -Infinity;
  for (const [name, res] of Object.entries(candidates)) {
    if (res.sumPct > bestSum) {
      bestSum = res.sumPct;
      bestName = name;
    }
  }
  const shadowRemUnder220 = postShadowsLast10.filter((r) => typeof r.removedAtSec === 'number' && r.removedAtSec < 220).length;
  const shadowOver120 = postShadowsLast10.filter((r) => Number(r.peakGainPct || 0) >= 120 && (r.removedAtSec == null || r.removedAtSec >= 300)).length;
  if (bestName === 'EXTENDED_RUNNER' && (rugsUnder220s >= 2 || shadowRemUnder220 >= 2)) {
    bestName = candidates.SHORT_CYCLE_RUNNER.sumPct >= candidates.DEFENSIVE_RUNNER.sumPct ? 'SHORT_CYCLE_RUNNER' : 'DEFENSIVE_RUNNER';
  }

  return {
    sampleSizeClean: cleanRecent.length,
    decoyMismatchLast12,
    rugsUnder220s,
    reached100Pct,
    medianPeakPct,
    shadowSurvivedOver120Count: shadowOver120,
    recommendedRegime: bestName,
    recommendedParams: candidates[bestName].params,
    candidates,
  };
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

  const allRwRecent = readJsonl(REJECTED_FILE, 60);
  const rwTs = (r) => r.finalizedAtMs || r.rejectedAtMs || r.poolCreatedAtMs || r.savedAt || r.startedAt || 0;
  const rej60m = allRwRecent.filter((r) => rwTs(r) >= cutoff60m && r.rejectReason !== 'POST_EXIT_SHADOW');
  const postShadows60m = allRwRecent.filter((r) => rwTs(r) >= cutoff60m && r.rejectReason === 'POST_EXIT_SHADOW');
  const postShadowsLast10 = allRwRecent.filter((r) => r.rejectReason === 'POST_EXIT_SHADOW').slice(-10);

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
  const rollingBacktest = computeRollingBacktest(trades, postShadowsLast10);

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
  const payload = JSON.parse(process.argv[3] || '{}');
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
    reason: next.reason,
    planSummary: next.planSummary,
  }) + '\n', 'utf8');
  console.log('✅ Applied Lane 5 adaptive policy:', next.regime, '|', next.updatedAtWib);
} else {
  console.error('Unknown command:', cmd);
  process.exit(1);
}
