import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { DEFAULT_SWAP_WALLET, getBrowserBuySwapRoute, getBrowserSellSwapRoute } from '../src/browser-swap-route.ts';
import { describeSwapRoute, matchesRequestedPool } from './flash-swap-route-audit.mjs';
import {
  ARMS, CANDLE_FRESH_MS, ENTRY_QUOTE_MS, PROFIT_LOCK_ARM, SAME_NAME_EXIT_POLICY, TRIAL_STAKE_USD,
  RECOVERY_CONFIRMED_ARM, RECOVERY_EXIT_POLICY, confirmedRecoverySellDecision,
  closedCandles, isNoLiquidity, observeRecovery, paperSellDecision, postExitRecoveryAnchor, priorSameNameRugs,
  quoteDecision, rateLimitKind, recoveryAnchor,
} from './flash-recovery-quote-trial.mjs';

const [startText, endText, ...options] = process.argv.slice(2);
const postExit = options.includes('--post-exit');
const dataDir = options.find(option => option !== '--post-exit') ?? join(process.cwd(), 'data/follower-flash');
const start = Number(startText);
const end = Number(endText);
if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start) {
  throw new Error('Usage: run-flash-recovery-quote-trial.mjs START_MS END_MS [DATA_DIR] [--post-exit]');
}

const trialDir = join(dataDir, postExit ? 'reentry-quote-trials' : 'recovery-quote-trials', String(start));
mkdirSync(trialDir, { recursive: true });
const statePath = join(trialDir, 'state.json');
const auditPath = join(trialDir, 'events.jsonl');
const inputPath = join(dataDir, postExit ? 'trades.jsonl' : 'adaptive-entry-waits.jsonl');
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { start, end, watches: {} };
if (state.start !== start || state.end !== end) throw new Error('Trial date range does not match checkpoint');
state.startedAt ??= Date.now();
state.backoffUntil ??= 0;
state.api ??= Object.fromEntries(['buy', 'sell', 'chart'].map(name => [
  name, { requests: 0, http429: 0, apiRateLimits: 0, otherErrors: 0, noLiquidity: 0 },
]));
for (const watch of Object.values(state.watches)) {
  watch.arms ??= Object.fromEntries(ARMS.map(arm => [arm, {}]));
}

const wib = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'long', timeStyle: 'medium' });
const chartPollMs = 4_000;
const quotePollMs = 4_000;
const idleProbeMs = postExit ? 10_000 : 45_000;
let page;
let browser;
let inputKey;
let stopped = false;

function localConfig(file) {
  try { return JSON.parse(readFileSync(join(dataDir, file), 'utf8')); }
  catch { return {}; }
}

function record(phase, watch, extra = {}) {
  appendFileSync(auditPath, JSON.stringify({
    at: Date.now(), phase, mint: watch?.mint, symbol: watch?.symbol, ...extra,
  }) + '\n', 'utf8');
}

function recordApiResult(kind, watch, result) {
  const stats = state.api[kind];
  stats.requests++;
  if (result.ok) return;
  const limit = rateLimitKind(result.status, result.error, result.apiCode);
  if (limit) {
    stats[limit === 'HTTP_429' ? 'http429' : 'apiRateLimits']++;
    if (postExit) state.backoffUntil = Math.max(state.backoffUntil, Date.now() + 30_000);
    record('RATE_LIMIT', watch, { kind, limit, httpStatus: result.status, apiCode: result.apiCode,
      error: result.error, backoffUntil: state.backoffUntil });
  } else if (isNoLiquidity(result)) stats.noLiquidity++;
  else stats.otherErrors++;
}

const canRequest = () => Date.now() >= state.backoffUntil;

function atomicWrite(file, body) {
  const tmp = file + '.tmp';
  writeFileSync(tmp, body, 'utf8');
  renameSync(tmp, file);
}

function armStats(watches, name) {
  const arms = watches.map(w => w.arms[name]).filter(Boolean);
  const closed = arms.filter(a => a.exit).map(a => a.exit);
  return {
    entered: arms.filter(a => a.position).length,
    open: arms.filter(a => a.position && !a.exit).length,
    waiting: arms.filter(a => !a.position && !a.endReason).length,
    closed: closed.length,
    wins: closed.filter(x => x.netUsd > 0).length,
    stops: closed.filter(x => x.reason.startsWith('STOP_LOSS_')).length,
    rugs: closed.filter(x => x.reason === 'NO_SELL_ROUTE_2X').length,
    locks: closed.filter(x => x.reason === 'PROFIT_LOCK_20').length,
    grossUsd: closed.reduce((sum,x) => sum + x.grossUsd, 0),
    netUsd: closed.reduce((sum,x) => sum + x.netUsd, 0),
  };
}

function snapshot(finished = false, paused = false) {
  const watches = Object.values(state.watches);
  const eligible = watches.filter(w => w.status === 'ELIGIBLE');
  const pairedCloses = eligible.filter(w => ARMS.every(arm => w.arms[arm].exit));
  const pairedNetUsd = Object.fromEntries(ARMS.map(arm => [
    arm, pairedCloses.reduce((sum, w) => sum + w.arms[arm].exit.netUsd, 0),
  ]));
  const stats = Object.fromEntries(ARMS.map(name => [name, armStats(eligible, name)]));
  const confirmedWatches = eligible.filter(w => w.arms[RECOVERY_CONFIRMED_ARM]);
  const confirmedPairs = confirmedWatches.filter(w => w.arms.QUOTE_CAP_10.exit && w.arms[RECOVERY_CONFIRMED_ARM].exit);
  const confirmedStops = {
    policy: RECOVERY_EXIT_POLICY,
    stats: armStats(confirmedWatches, RECOVERY_CONFIRMED_ARM),
    closedPairs: confirmedPairs.length,
    pairedNetUsd: {
      control: armStats(confirmedPairs, 'QUOTE_CAP_10').netUsd,
      confirmed: armStats(confirmedPairs, RECOVERY_CONFIRMED_ARM).netUsd,
    },
  };
  const lockWatches = watches.filter(w => w.arms[PROFIT_LOCK_ARM]);
  const lockPairs = lockWatches.filter(w => w.arms.QUOTE_CAP_10.exit && w.arms[PROFIT_LOCK_ARM].exit);
  const sameNameRug = postExit ? {
    identified: watches.filter(w => w.sameNameRug).length,
    enrolled: lockWatches.length,
    closedPairs: lockPairs.length,
    control: armStats(lockWatches, 'QUOTE_CAP_10'),
    lock: armStats(lockWatches, PROFIT_LOCK_ARM),
    pairedNetUsd: {
      control: armStats(lockPairs, 'QUOTE_CAP_10').netUsd,
      lock: armStats(lockPairs, PROFIT_LOCK_ARM).netUsd,
    },
  } : null;
  const summary = {
    status: finished ? 'FINISHED' : paused ? 'PAUSED' : Date.now() >= end ? 'DRAINING' : 'RUNNING',
    start, end, startedAt: state.startedAt, updatedAt: Date.now(),
    adaptiveCandidates: watches.length, eligible: eligible.length,
    unavailable: watches.filter(w => !['ELIGIBLE', 'DROP_NOT_OVER_25'].includes(w.status)).length,
    signals: eligible.reduce((sum,w) => sum + w.signals, 0),
    cappedQuotesRejected: eligible.reduce((sum,w) => sum + w.rejections, 0),
    pairedEntries: eligible.filter(w => ARMS.every(arm => w.arms[arm].position)).length,
    pairedCloses: pairedCloses.length, pairedNetUsd, stats, api: state.api, backoffUntil: state.backoffUntil,
    buyMonitoring: postExit ? watches.filter(w => !w.buyRouteEndedAt).length : null,
    buyRouteEnded: watches.filter(w => w.buyRouteEndedAt).length, sameNameRug, confirmedStops,
  };
  atomicWrite(statePath, JSON.stringify(state) + '\n');
  atomicWrite(join(trialDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  const lines = [
    postExit ? '# Paper Adaptive · re-entry dan pemantauan quote beli' : '# Paper Adaptive · batas quote 10%', '',
    `Periode ${wib.format(start)} – ${wib.format(end)} WIB.`,
    `Status ${{ FINISHED: 'Selesai', PAUSED: 'Dijeda', DRAINING: 'Masih memantau token tersisa', RUNNING: 'Berjalan' }[summary.status]}. Pembaruan ${wib.format(summary.updatedAt)} WIB.`, '',
    postExit
      ? `Posisi Adaptive yang sudah ditutup ${summary.adaptiveCandidates}, pantauan dengan data chart ${summary.eligible},`
      : `Kandidat Adaptive ${summary.adaptiveCandidates}, drop >25% dengan data cukup ${summary.eligible},`,
    `data awal belum cukup ${summary.unavailable}, sinyal pemulihan ${summary.signals},`,
    `quote di atas batas ${summary.cappedQuotesRejected}, pasangan dengan dua exit ${summary.pairedCloses}.`, '',
    '| Varian | Entry | Terbuka | Ditutup | Menang bersih | Stop loss | Rug | Kotor USD | Bersih USD | Bersih pada pasangan USD |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...ARMS.map(arm => {
      const s = stats[arm];
      return `| ${arm} | ${s.entered} | ${s.open} | ${s.closed} | ${s.wins} | ${s.stops} | ${s.rugs} | ${s.grossUsd.toFixed(2)} | ${s.netUsd.toFixed(2)} | ${pairedNetUsd[arm].toFixed(2)} |`;
    }),
    '', postExit ? 'P&L menghitung re-entry yang sudah ditutup. Entri baru berakhir di batas periode, lalu quote beli berlanjut untuk token yang route-nya masih hidup.'
      : 'P&L hanya menghitung posisi yang ditutup selama periode. Posisi terbuka dicatat terpisah.', '',
  ];
  lines.push(
    '## Pemulihan 50% dengan konfirmasi SL', '',
    'Entry sesudah drop >25% dan pemulihan 50%, batas quote 10%, TP +25%, konfirmasi SL 2,5 detik, hard SL −25%.',
    `Posisi ${confirmedStops.stats.entered}, terbuka ${confirmedStops.stats.open}, ditutup ${confirmedStops.stats.closed}, laba bersih $${confirmedStops.stats.netUsd.toFixed(2)}.`,
    `Pasangan selesai ${confirmedStops.closedPairs}. Bersih pembanding $${confirmedStops.pairedNetUsd.control.toFixed(2)}, dengan konfirmasi $${confirmedStops.pairedNetUsd.confirmed.toFixed(2)}.`, '',
  );
  if (postExit) lines.push(
    '## Re-entry setelah rugpull pada token senama', '',
    `Pasangan teridentifikasi ${sameNameRug.identified}, diikutkan ${sameNameRug.enrolled}, kedua posisi ditutup ${sameNameRug.closedPairs}.`, '',
    '| Varian · batas quote 10% | Entry | Terbuka | Ditutup | Kunci laba | Bersih USD | Bersih pada pasangan USD |',
    '|---|---:|---:|---:|---:|---:|---:|',
    `| TP +25% | ${sameNameRug.control.entered} | ${sameNameRug.control.open} | ${sameNameRug.control.closed} | ${sameNameRug.control.locks} | ${sameNameRug.control.netUsd.toFixed(2)} | ${sameNameRug.pairedNetUsd.control.toFixed(2)} |`,
    `| TP +50%, kunci +20% setelah +25% | ${sameNameRug.lock.entered} | ${sameNameRug.lock.open} | ${sameNameRug.lock.closed} | ${sameNameRug.lock.locks} | ${sameNameRug.lock.netUsd.toFixed(2)} | ${sameNameRug.pairedNetUsd.lock.toFixed(2)} |`, '',
    `Pencatatan mulai ${wib.format(state.startedAt)} WIB. Token masih dipantau ${summary.buyMonitoring}, route berakhir ${summary.buyRouteEnded}.`, '',
    '| API | Percobaan | HTTP 429 | Rate limit dari respons API | No liquidity | Error lain |',
    '|---|---:|---:|---:|---:|---:|',
    ...Object.entries(summary.api).map(([name, x]) =>
      `| ${name} | ${x.requests} | ${x.http429} | ${x.apiRateLimits} | ${x.noLiquidity} | ${x.otherErrors} |`), '',
  );
  atomicWrite(join(trialDir, 'report.md'), lines.join('\n'));
}

async function getPage() {
  if (page && !page.isClosed() && browser?.isConnected() && isGmgn(page)) return page;
  if (!browser?.isConnected()) browser = await chromium.connectOverCDP('http://127.0.0.1:9223', { timeout: 4000 });
  page = browser.contexts().flatMap(context => context.pages()).find(isGmgn);
  if (!page) throw new Error('GMGN page unavailable');
  return page;
}

function isGmgn(p) { return /^https:\/\/gmgn\.ai(?:\/|$)/.test(p.url()); }

async function loadCandles(mint, limit) {
  return (await getPage()).evaluate(async ({ address, limit }) => {
    const url = '/api/v1/token_mcap_candles/sol/' + encodeURIComponent(address) + '?resolution=1s&limit=' + limit;
    const response = await fetch(url, { credentials: 'include', signal: AbortSignal.timeout(2500) });
    if (!response.ok) throw new Error('CHART_HTTP_' + response.status);
    const body = await response.json();
    if (Number(body?.code) === 429) throw new Error('CHART_API_RATE_LIMIT');
    if (body?.code && !Array.isArray(body?.data?.list) && (body.msg || body.message)) {
      throw new Error(String(body.msg || body.message));
    }
    if (!Array.isArray(body?.data?.list)) throw new Error('CHART_DATA_UNAVAILABLE');
    return { candles: body.data.list, pool: body.data._debug_tpool?.pool_address ?? body._debug_tpool?.pool_address ?? null };
  }, { address: mint, limit });
}

function scanEntries() {
  if (!existsSync(inputPath)) return false;
  const st = statSync(inputPath);
  const key = st.ino + ':' + st.size;
  if (key === inputKey) return false;
  const rows = [];
  for (const line of readFileSync(inputPath, 'utf8').split('\n')) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(row?.mint)) continue;
    if (postExit ? row.laneId === 'lane5' && row.dryRun === true && !row.isRealTrade : row.phase === 'ENTERED') rows.push(row);
  }
  const sameName = postExit ? priorSameNameRugs(rows) : new Map();
  let changed = false;
  for (const row of rows) {
    const at = postExit ? row.exitTime : row.enteredAtMs;
    if (!Number.isFinite(at) || at < start || at >= end) continue;
    let watch = state.watches[row.mint];
    if (!watch) {
      watch = state.watches[row.mint] = {
        mint: row.mint, symbol: row.symbol, adaptiveEntryAt: postExit ? row.entryTime : at,
        referenceAt: postExit ? at : row.firstValidQuoteAtMs ?? at, status: 'PENDING',
        requestedPool: postExit ? null : row.lastQuoteRoute?.requestedPool ?? row.lastQuoteRoute?.pools?.[0] ?? null,
        nextChartAt: 0, nextBuyAt: 0, initAttempts: 0, signals: 0, rejections: 0, noBuyRoute: 0,
        arms: Object.fromEntries(ARMS.map(arm => [arm, {}])),
      };
      record(postExit ? 'POST_EXIT_CANDIDATE' : 'CANDIDATE', watch, {
        adaptiveEntryAt: watch.adaptiveEntryAt, referenceAt: watch.referenceAt, adaptiveExitReason: postExit ? row.exitReason : undefined,
      });
      changed = true;
    }
    const previous = sameName.get(row);
    if (previous && !watch.sameNameRug && watch.referenceAt === at) {
      watch.sameNameRug = previous;
      const enrolled = !watch.buyRouteEndedAt && waiting(watch.arms.QUOTE_CAP_10);
      if (enrolled) watch.arms[PROFIT_LOCK_ARM] = {};
      record('SAME_NAME_RUG_PREDECESSOR', watch, { previous, enrolled });
      changed = true;
    }
  }
  inputKey = key;
  return changed;
}

const waiting = arm => !arm.position && !arm.endReason;
const open = arm => arm.position && !arm.exit;
const hasWaiting = watch => Object.values(watch.arms).some(waiting);
const followBuys = watch => postExit ? !watch.buyRouteEndedAt : watch.status === 'ELIGIBLE' && hasWaiting(watch);

function refreshSignal(watch, signal) {
  watch.signal = signal;
  watch.signals++;
  watch.nextBuyAt = 0;
  record('RECOVERY_50', watch, signal);
}

async function updateChart(watch) {
  watch.nextChartAt = Date.now() + chartPollMs;
  const { candles, pool } = await loadCandles(watch.mint, watch.status === 'PENDING' ? 1000 : 180);
  const now = Date.now();
  if (now >= end) return;
  watch.chartPool = pool;
  if (watch.status === 'PENDING') {
    watch.initAttempts++;
    const anchor = postExit
      ? postExitRecoveryAnchor(candles, watch.referenceAt, now)
      : recoveryAnchor(candles, watch.referenceAt, now);
    if (!anchor) {
      watch.nextChartAt = now + 15_000;
      return;
    }
    if (anchor.status !== 'ELIGIBLE') {
      if (anchor.status !== 'DROP_NOT_OVER_25' && watch.initAttempts < 3) return;
      watch.status = anchor.status;
      record(anchor.status, watch, { drop: anchor.drop });
      return;
    }
    Object.assign(watch, anchor);
    record('ELIGIBLE', watch, { drop: anchor.drop, supply: anchor.supply, chartPool: pool });
    const target = watch.low ? (watch.peak.price + watch.low.price) / 2 : null;
    if (target != null && now - watch.last.time <= CANDLE_FRESH_MS && watch.last.price >= target) {
      refreshSignal(watch, { observedAt: now, candleAt: watch.last.time, target, peak: watch.peak, low: watch.low });
      watch.peak = watch.last;
      watch.low = null;
    }
  }
  for (const point of closedCandles(candles, now)) {
    if (point.time < watch.referenceAt) continue;
    const signal = observeRecovery(watch, point, now);
    if (signal) refreshSignal(watch, signal);
  }
  if (now - watch.last.time > 30_000) watch.nextChartAt = now + 15_000;
}

async function updateBuy(watch, settings, market) {
  const now = Date.now();
  if (watch.nextBuyAt > now) return;
  if (!(market.solPriceUsd > 0)) {
    watch.nextBuyAt = now + idleProbeMs;
    return;
  }
  const signal = now < end && hasWaiting(watch) && watch.signal && now <= watch.signal.observedAt + ENTRY_QUOTE_MS
    ? watch.signal : null;
  watch.nextBuyAt = now + (signal ? quotePollMs : idleProbeMs);
  const buy = await getBrowserBuySwapRoute(await getPage(), watch.mint, DEFAULT_SWAP_WALLET,
    TRIAL_STAKE_USD, market.solPriceUsd, settings.buySlippagePercent ?? 15, 1, watch.requestedPool ?? undefined);
  const at = Date.now();
  recordApiResult('buy', watch, buy);
  if (at >= end && !postExit) return;
  const route = describeSwapRoute(buy, 'BUY', watch.mint);
  const hasWrongPool = Boolean(watch.requestedPool && route.pools.length && !matchesRequestedPool(route, watch.requestedPool));
  const valid = route.usable && !hasWrongPool && Number.isFinite(buy.impliedPriceUsd) && buy.impliedPriceUsd > 0 &&
    /^[0-9]+$/.test(buy.quote?.inAmount ?? '') && Number(buy.quote.inAmount) > 0;
  const poolMatches = watch.chartPool && route.pools.length ? route.pools.includes(watch.chartPool) : null;
  const quoteMcap = valid && watch.supply ? buy.impliedPriceUsd * watch.supply : null;
  const choices = {};
  for (const name of ARMS) {
    const arm = watch.arms[name];
    if (!waiting(arm) || !signal || at >= end) continue;
    choices[name] = valid ? quoteDecision(name, quoteMcap, watch.last, signal, at, poolMatches)
      : hasWrongPool ? 'BUY_POOL_DIFFERS' : 'NO_VALID_BUY_QUOTE';
    if (choices[name] === 'QUOTE_ABOVE_CAP') watch.rejections++;
    if (choices[name] !== 'ACCEPT') continue;
    const sl = localConfig('flash-multi-lane-state.json').adaptivePolicy?.stopLossPercent ?? market.adaptivePolicy?.stopLossPercent;
    if (!Number.isFinite(sl) || sl >= 0) { choices[name] = 'ADAPTIVE_SL_UNAVAILABLE'; continue; }
    arm.position = {
      at, inLamports: buy.quote.inAmount, tokenRaw: buy.quote.outAmount,
      decimals: buy.quote.outDecimals ?? 6, stopLossPercent: sl,
      pool: route.pools[0] ?? null, quoteMcap, nextSellAt: at + quotePollMs, noRoute: 0,
      feeSol: (settings.priorityFeeSol ?? 0.0001) + (settings.tipFeeSol ?? 0.0001) + 0.000025,
    };
    record('PAPER_ENTRY', watch, { arm: name, ...arm.position });
    if (name === 'QUOTE_CAP_10') {
      const confirmed = watch.arms[RECOVERY_CONFIRMED_ARM] = {
        position: { ...arm.position, takeProfitPercent: 25, exitPolicy: { ...RECOVERY_EXIT_POLICY } },
      };
      record('PAPER_ENTRY', watch, { arm: RECOVERY_CONFIRMED_ARM, previous: watch.sameNameRug, ...confirmed.position });
    }
    const lock = watch.arms[PROFIT_LOCK_ARM];
    if (name === 'QUOTE_CAP_10' && lock && waiting(lock)) {
      lock.position = { ...arm.position, ...SAME_NAME_EXIT_POLICY };
      choices[PROFIT_LOCK_ARM] = 'ACCEPT';
      record('PAPER_ENTRY', watch, { arm: PROFIT_LOCK_ARM, previous: watch.sameNameRug, ...lock.position });
    }
  }
  record(signal ? 'BUY_QUOTE' : 'LIQUIDITY_PROBE', watch, { quoteAt: at, httpStatus: buy.status, apiCode: buy.apiCode, route,
    priceUsd: buy.impliedPriceUsd, quoteMcap, choices, poolMatches,
    candleAt: watch.last?.time, candleMcap: watch.last?.price, chartPool: watch.chartPool,
    premiumPercent: quoteMcap == null || !watch.last ? null : 100 * (quoteMcap / watch.last.price - 1) });
  if (valid) watch.noBuyRoute = 0;
  else if (isNoLiquidity(buy)) watch.noBuyRoute++;
  else watch.noBuyRoute = 0;
  if (watch.noBuyRoute >= 2) {
    watch.buyRouteEndedAt = at;
    for (const arm of Object.values(watch.arms)) if (waiting(arm)) arm.endReason = 'NO_BUY_ROUTE_2X';
    record('BUY_MONITOR_ENDED', watch, { reason: 'NO_BUY_ROUTE_2X' });
  }
}

async function updateSells(watch, settings) {
  const quotes = new Map();
  for (const [name, arm] of Object.entries(watch.arms)) {
    if (!open(arm) || arm.position.nextSellAt > Date.now()) continue;
    const pos = arm.position;
    const key = pos.tokenRaw + ':' + pos.decimals;
    if (!quotes.has(key)) {
      if (!canRequest()) return;
      const result = await getBrowserSellSwapRoute(await getPage(), watch.mint, DEFAULT_SWAP_WALLET,
        pos.tokenRaw, pos.decimals, settings.sellSlippagePercent ?? 20, 1, undefined, true);
      quotes.set(key, { result, at: Date.now() });
      recordApiResult('sell', watch, result);
    }
    const { result, at } = quotes.get(key);
    if (at >= end && !postExit) return;
    pos.nextSellAt = at + quotePollMs;
    const route = describeSwapRoute(result, 'SELL', watch.mint);
    pos.noRoute = isNoLiquidity(result) ? pos.noRoute + 1 : 0;
    const loss = pos.noRoute >= 2;
    const decision = loss ? { reason: 'NO_SELL_ROUTE_2X', pnlPercent: -100 }
      : route.usable ? (pos.exitPolicy?.version === RECOVERY_EXIT_POLICY.version
        ? confirmedRecoverySellDecision(pos, route.outAmount, at)
        : paperSellDecision(pos, route.outAmount, at)) : null;
    if (decision && Object.hasOwn(decision, 'slConfirmation')) {
      if (decision.slPhase) record(decision.slPhase, watch, {
        arm: name, quoteAt: at, pnlPercent: decision.pnlPercent, first: pos.slConfirmation ?? decision.slConfirmation,
      });
      pos.slConfirmation = decision.slConfirmation;
      if (decision.nextSellAt) pos.nextSellAt = decision.nextSellAt;
    }
    if (decision?.lockArmed && !pos.lockArmed) {
      pos.lockArmed = true;
      record('PROFIT_LOCK_ARMED', watch, { arm: name, quoteAt: at, pnlPercent: decision.pnlPercent, floor: pos.profitLock.floor });
    }
    record('SELL_QUOTE', watch, { arm: name, quoteAt: at, httpStatus: result.status, apiCode: result.apiCode, route, ...decision });
    if (!decision?.reason) continue;
    const grossUsd = TRIAL_STAKE_USD * decision.pnlPercent / 100;
    const solUsdAtEntry = TRIAL_STAKE_USD / (Number(pos.inLamports) / 1e9);
    const feeUsd = (loss ? 1 : 2) * pos.feeSol * solUsdAtEntry + TRIAL_STAKE_USD * (loss ? 0.01 : 0.02);
    arm.exit = { at, ...decision, grossUsd, feeUsd, netUsd: grossUsd - feeUsd };
    record('PAPER_EXIT', watch, { arm: name, ...arm.exit });
  }
}

function dueAt(w) {
  const arms = Object.values(w.arms);
  const sellAt = Math.min(...arms.filter(open).map(a => a.position.nextSellAt));
  const buyAt = followBuys(w) ? w.nextBuyAt : Infinity;
  const needsChart = Date.now() < end && (
    (w.status === 'PENDING' && !w.buyRouteEndedAt) || (w.status === 'ELIGIBLE' && hasWaiting(w))
  );
  return Math.min(sellAt, buyAt, needsChart ? w.nextChartAt : Infinity);
}

async function advance(watch, settings, market) {
  if (!canRequest() || (!postExit && Date.now() >= end)) return;
  try {
    if (watch.status === 'ELIGIBLE') await updateSells(watch, settings);
    if (canRequest() && Date.now() < end && !watch.buyRouteEndedAt &&
        (watch.status === 'PENDING' || (watch.status === 'ELIGIBLE' && hasWaiting(watch))) && watch.nextChartAt <= Date.now()) {
      try {
        await updateChart(watch);
        recordApiResult('chart', watch, { ok: true });
        watch.chartErrors = 0;
      } catch (err) {
        recordApiResult('chart', watch, { ok: false, error: err.message });
        watch.chartErrors = (watch.chartErrors ?? 0) + 1;
        if (!postExit && watch.status === 'PENDING' && watch.chartErrors >= 3) watch.status = 'INITIAL_CHART_UNAVAILABLE';
        record('CHART_ERROR', watch, { error: err.message, status: watch.status });
      }
    }
    if (canRequest() && (postExit || Date.now() < end) && followBuys(watch)) {
      await updateBuy(watch, settings, market);
    }
  } catch (err) {
    watch.nextChartAt = Date.now() + 10_000;
    watch.nextBuyAt = watch.nextChartAt;
    for (const arm of Object.values(watch.arms ?? {})) if (open(arm)) arm.position.nextSellAt = watch.nextChartAt;
    record('POLL_ERROR', watch, { error: err.message });
  }
}

async function main() {
  process.once('SIGTERM', () => { stopped = true; });
  process.once('SIGINT', () => { stopped = true; });
  const shouldRun = () => Date.now() < end || (postExit && Object.values(state.watches).some(w => Number.isFinite(dueAt(w))));
  if (shouldRun()) {
    await getPage();
    console.log(postExit ? 'Paper re-entry ready' : 'Paper recovery quote cap ready', wib.format(start), '–', wib.format(end), 'WIB');
    record('TRIAL_STARTED_OR_RESUMED', null, { start, end, postExit, stakeUsd: TRIAL_STAKE_USD });
    record('RECOVERY_EXIT_POLICY_ACTIVE', null, { arm: RECOVERY_CONFIRMED_ARM, policy: RECOVERY_EXIT_POLICY });
    console.log('Recovery 50% paper exits active', RECOVERY_EXIT_POLICY.version, 'SL confirmation 2500ms, hard SL -25%, TP +25%');
  }
  snapshot();
  let nextHeartbeatAt = 0;
  while (!stopped && shouldRun()) {
    const changed = Date.now() < end && scanEntries();
    const market = localConfig('flash-multi-lane-state.json');
    const settings = localConfig('flash-settings.json');
    const due = canRequest() ? Object.values(state.watches).filter(w => dueAt(w) <= Date.now())
      .sort((a,b) => dueAt(a) - dueAt(b)).slice(0, postExit ? 1 : 3) : [];
    await Promise.all(due.map(w => advance(w, settings, market)));
    if (changed || due.length || Date.now() >= nextHeartbeatAt) {
      snapshot();
      nextHeartbeatAt = Date.now() + 30_000;
    }
    if (!stopped && shouldRun()) await delay(Date.now() < end ? Math.min(1000, end - Date.now()) : 1000);
  }
  const finished = Date.now() >= end && !shouldRun();
  snapshot(finished, !finished && stopped);
  record(finished ? 'TRIAL_FINISHED' : 'TRIAL_PAUSED', null, { start, end });
  if (finished) console.log('Paper recovery quote cap finished', wib.format(end), 'WIB');
}

await main();
await browser?.close();
