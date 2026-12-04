import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { DEFAULT_SWAP_WALLET, getBrowserBuySwapRoute, getBrowserSellSwapRoute } from '../src/browser-swap-route.ts';
import { describeSwapRoute, matchesRequestedPool } from './flash-swap-route-audit.mjs';
import {
  ARMS, CANDLE_FRESH_MS, ENTRY_QUOTE_MS, TRIAL_STAKE_USD, closedCandles, isNoLiquidity,
  observeRecovery, paperSellDecision, quoteDecision, recoveryAnchor,
} from './flash-recovery-quote-trial.mjs';

const [startText, endText, dataDir = join(process.cwd(), 'data/follower-flash')] = process.argv.slice(2);
const start = Number(startText);
const end = Number(endText);
if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start) {
  throw new Error('Usage: run-flash-recovery-quote-trial.mjs START_MS END_MS [DATA_DIR]');
}

const trialDir = join(dataDir, 'recovery-quote-trials', String(start));
mkdirSync(trialDir, { recursive: true });
const statePath = join(trialDir, 'state.json');
const auditPath = join(trialDir, 'events.jsonl');
const entryPath = join(dataDir, 'adaptive-entry-waits.jsonl');
const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { start, end, watches: {} };
if (state.start !== start || state.end !== end) throw new Error('Trial date range does not match checkpoint');

const wib = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'long', timeStyle: 'medium' });
const chartPollMs = 4_000;
const quotePollMs = 4_000;
const idleProbeMs = 45_000;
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

function atomicWrite(file, body) {
  const tmp = file + '.tmp';
  writeFileSync(tmp, body, 'utf8');
  renameSync(tmp, file);
}

function snapshot(finished = false) {
  const watches = Object.values(state.watches);
  const eligible = watches.filter(w => w.status === 'ELIGIBLE');
  const pairedCloses = eligible.filter(w => ARMS.every(arm => w.arms[arm].exit));
  const pairedNetUsd = Object.fromEntries(ARMS.map(arm => [
    arm, pairedCloses.reduce((sum, w) => sum + w.arms[arm].exit.netUsd, 0),
  ]));
  const stats = Object.fromEntries(ARMS.map(name => {
    const arms = eligible.map(w => w.arms[name]);
    const closed = arms.filter(a => a.exit).map(a => a.exit);
    return [name, {
      entered: arms.filter(a => a.position).length,
      open: arms.filter(a => a.position && !a.exit).length,
      waiting: arms.filter(a => !a.position && !a.endReason).length,
      closed: closed.length,
      wins: closed.filter(x => x.netUsd > 0).length,
      stops: closed.filter(x => x.reason === 'STOP_LOSS_ADAPTIVE').length,
      rugs: closed.filter(x => x.reason === 'NO_SELL_ROUTE_2X').length,
      grossUsd: closed.reduce((sum,x) => sum + x.grossUsd, 0),
      netUsd: closed.reduce((sum,x) => sum + x.netUsd, 0),
    }];
  }));
  const summary = {
    status: finished ? 'FINISHED' : 'RUNNING', start, end, updatedAt: Date.now(),
    adaptiveCandidates: watches.length, eligible: eligible.length,
    unavailable: watches.filter(w => !['ELIGIBLE', 'DROP_NOT_OVER_25'].includes(w.status)).length,
    signals: eligible.reduce((sum,w) => sum + w.signals, 0),
    cappedQuotesRejected: eligible.reduce((sum,w) => sum + w.rejections, 0),
    pairedEntries: eligible.filter(w => ARMS.every(arm => w.arms[arm].position)).length,
    pairedCloses: pairedCloses.length, pairedNetUsd, stats,
  };
  atomicWrite(statePath, JSON.stringify(state) + '\n');
  atomicWrite(join(trialDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  const lines = [
    '# Paper Adaptive · batas quote 10%', '',
    `Periode ${wib.format(start)} – ${wib.format(end)} WIB.`,
    `Status ${finished ? 'Selesai' : 'Berjalan'}. Pembaruan ${wib.format(summary.updatedAt)} WIB.`, '',
    `Kandidat Adaptive ${summary.adaptiveCandidates}, drop >25% dengan data cukup ${summary.eligible},`,
    `data awal belum cukup ${summary.unavailable}, sinyal pemulihan ${summary.signals},`,
    `quote di atas batas ${summary.cappedQuotesRejected}, pasangan dengan dua exit ${summary.pairedCloses}.`, '',
    '| Varian | Entry | Terbuka | Ditutup | Menang bersih | Stop loss | Rug | Kotor USD | Bersih USD | Bersih pada pasangan USD |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...ARMS.map(arm => {
      const s = stats[arm];
      return `| ${arm} | ${s.entered} | ${s.open} | ${s.closed} | ${s.wins} | ${s.stops} | ${s.rugs} | ${s.grossUsd.toFixed(2)} | ${s.netUsd.toFixed(2)} | ${pairedNetUsd[arm].toFixed(2)} |`;
    }),
    '', 'P&L hanya menghitung posisi yang ditutup selama periode. Posisi terbuka dicatat terpisah.', '',
  ];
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
    if (!Array.isArray(body?.data?.list)) throw new Error('CHART_DATA_UNAVAILABLE');
    return { candles: body.data.list, pool: body.data._debug_tpool?.pool_address ?? body._debug_tpool?.pool_address ?? null };
  }, { address: mint, limit });
}

function scanEntries() {
  if (!existsSync(entryPath)) return false;
  const st = statSync(entryPath);
  const key = st.ino + ':' + st.size;
  if (key === inputKey) return false;
  let changed = false;
  for (const line of readFileSync(entryPath, 'utf8').split('\n')) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row.phase !== 'ENTERED' || !Number.isFinite(row.enteredAtMs) || row.enteredAtMs < start || row.enteredAtMs >= end ||
        !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(row.mint) || Object.hasOwn(state.watches, row.mint)) continue;
    const watch = state.watches[row.mint] = {
      mint: row.mint, symbol: row.symbol, adaptiveEntryAt: row.enteredAtMs,
      referenceAt: row.firstValidQuoteAtMs ?? row.enteredAtMs, status: 'PENDING',
      requestedPool: row.lastQuoteRoute?.requestedPool ?? row.lastQuoteRoute?.pools?.[0] ?? null,
      nextChartAt: 0, nextBuyAt: 0, initAttempts: 0, signals: 0, rejections: 0, noBuyRoute: 0,
    };
    record('CANDIDATE', watch, { adaptiveEntryAt: watch.adaptiveEntryAt, referenceAt: watch.referenceAt });
    changed = true;
  }
  inputKey = key;
  return changed;
}

const waiting = arm => !arm.position && !arm.endReason;
const open = arm => arm.position && !arm.exit;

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
    const anchor = recoveryAnchor(candles, watch.referenceAt, now);
    if (anchor.status !== 'ELIGIBLE') {
      if (anchor.status !== 'DROP_NOT_OVER_25' && watch.initAttempts < 3) return;
      watch.status = anchor.status;
      record(anchor.status, watch, { drop: anchor.drop });
      return;
    }
    Object.assign(watch, anchor);
    watch.arms = Object.fromEntries(ARMS.map(arm => [arm, {}]));
    record('ELIGIBLE', watch, { drop: anchor.drop, supply: anchor.supply, chartPool: pool });
    const target = (watch.peak.price + watch.low.price) / 2;
    if (now - watch.last.time <= CANDLE_FRESH_MS && watch.last.price >= target) {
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
  if (watch.nextBuyAt > now || !(market.solPriceUsd > 0)) return;
  const signal = watch.signal && now <= watch.signal.observedAt + ENTRY_QUOTE_MS ? watch.signal : null;
  watch.nextBuyAt = now + (signal ? quotePollMs : idleProbeMs);
  const buy = await getBrowserBuySwapRoute(await getPage(), watch.mint, DEFAULT_SWAP_WALLET,
    TRIAL_STAKE_USD, market.solPriceUsd, settings.buySlippagePercent ?? 15, 1, watch.requestedPool ?? undefined);
  const at = Date.now();
  if (at >= end) return;
  const route = describeSwapRoute(buy, 'BUY', watch.mint);
  const hasWrongPool = Boolean(watch.requestedPool && route.pools.length && !matchesRequestedPool(route, watch.requestedPool));
  const valid = route.usable && !hasWrongPool && Number.isFinite(buy.impliedPriceUsd) && buy.impliedPriceUsd > 0 &&
    /^[0-9]+$/.test(buy.quote?.inAmount ?? '') && Number(buy.quote.inAmount) > 0;
  const poolMatches = watch.chartPool && route.pools.length ? route.pools.includes(watch.chartPool) : null;
  const quoteMcap = valid ? buy.impliedPriceUsd * watch.supply : null;
  const choices = {};
  for (const name of ARMS) {
    const arm = watch.arms[name];
    if (!waiting(arm) || !signal) continue;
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
  }
  record(signal ? 'BUY_QUOTE' : 'LIQUIDITY_PROBE', watch, { quoteAt: at, route, quoteMcap, choices, poolMatches,
    candleAt: watch.last.time, candleMcap: watch.last.price, chartPool: watch.chartPool,
    premiumPercent: quoteMcap == null ? null : 100 * (quoteMcap / watch.last.price - 1) });
  if (valid) watch.noBuyRoute = 0;
  else if (isNoLiquidity(buy)) watch.noBuyRoute++;
  else watch.noBuyRoute = 0;
  if (watch.noBuyRoute >= 2) {
    for (const arm of Object.values(watch.arms)) if (waiting(arm)) arm.endReason = 'NO_BUY_ROUTE_2X';
    record('BUY_MONITOR_ENDED', watch, { reason: 'NO_BUY_ROUTE_2X' });
  }
}

async function updateSells(watch, settings) {
  const quotes = new Map();
  for (const name of ARMS) {
    const arm = watch.arms[name];
    if (!open(arm) || arm.position.nextSellAt > Date.now()) continue;
    const pos = arm.position;
    const key = pos.tokenRaw + ':' + pos.decimals;
    if (!quotes.has(key)) {
      const result = await getBrowserSellSwapRoute(await getPage(), watch.mint, DEFAULT_SWAP_WALLET,
        pos.tokenRaw, pos.decimals, settings.sellSlippagePercent ?? 20, 1, undefined, true);
      quotes.set(key, { result, at: Date.now() });
    }
    const { result, at } = quotes.get(key);
    if (at >= end) return;
    pos.nextSellAt = at + quotePollMs;
    const route = describeSwapRoute(result, 'SELL', watch.mint);
    pos.noRoute = isNoLiquidity(result) ? pos.noRoute + 1 : 0;
    const loss = pos.noRoute >= 2;
    const decision = loss ? { reason: 'NO_SELL_ROUTE_2X', pnlPercent: -100 }
      : route.usable ? paperSellDecision(pos, route.outAmount, at) : null;
    record('SELL_QUOTE', watch, { arm: name, quoteAt: at, route, ...decision });
    if (!decision?.reason) continue;
    const grossUsd = TRIAL_STAKE_USD * decision.pnlPercent / 100;
    const solUsdAtEntry = TRIAL_STAKE_USD / (Number(pos.inLamports) / 1e9);
    const feeUsd = (loss ? 1 : 2) * pos.feeSol * solUsdAtEntry + TRIAL_STAKE_USD * (loss ? 0.01 : 0.02);
    arm.exit = { at, ...decision, grossUsd, feeUsd, netUsd: grossUsd - feeUsd };
    record('PAPER_EXIT', watch, { arm: name, ...arm.exit });
  }
}

function dueAt(w) {
  if (w.status === 'PENDING') return w.nextChartAt;
  if (w.status !== 'ELIGIBLE') return Infinity;
  const arms = Object.values(w.arms);
  const sellAt = Math.min(...arms.filter(open).map(a => a.position.nextSellAt));
  return Math.min(sellAt, arms.some(waiting) ? Math.min(w.nextChartAt, w.nextBuyAt) : Infinity);
}

async function advance(watch, settings, market) {
  if (Date.now() >= end) return;
  try {
    if (watch.status === 'ELIGIBLE') await updateSells(watch, settings);
    if ((watch.status === 'PENDING' || Object.values(watch.arms ?? {}).some(waiting)) && watch.nextChartAt <= Date.now()) {
      try {
        await updateChart(watch);
        watch.chartErrors = 0;
      } catch (err) {
        watch.chartErrors = (watch.chartErrors ?? 0) + 1;
        if (watch.status === 'PENDING' && watch.chartErrors >= 3) watch.status = 'INITIAL_CHART_UNAVAILABLE';
        record('CHART_ERROR', watch, { error: err.message, status: watch.status });
      }
    }
    if (Date.now() < end && watch.status === 'ELIGIBLE' && Object.values(watch.arms).some(waiting)) {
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
  if (Date.now() < end) {
    await getPage();
    console.log('Paper recovery quote cap ready', wib.format(start), '–', wib.format(end), 'WIB');
    record('TRIAL_STARTED_OR_RESUMED', null, { start, end, stakeUsd: TRIAL_STAKE_USD });
  }
  snapshot();
  let nextHeartbeatAt = 0;
  while (!stopped && Date.now() < end) {
    const changed = scanEntries();
    const market = localConfig('flash-multi-lane-state.json');
    const settings = localConfig('flash-settings.json');
    const due = Object.values(state.watches).filter(w => dueAt(w) <= Date.now())
      .sort((a,b) => dueAt(a) - dueAt(b)).slice(0,3);
    await Promise.all(due.map(w => advance(w, settings, market)));
    if (changed || due.length || Date.now() >= nextHeartbeatAt) {
      snapshot();
      nextHeartbeatAt = Date.now() + 30_000;
    }
    if (!stopped && Date.now() < end) await delay(Math.min(1000, end - Date.now()));
  }
  const finished = Date.now() >= end;
  snapshot(finished);
  record(finished ? 'TRIAL_FINISHED' : 'TRIAL_PAUSED', null, { start, end });
  if (finished) console.log('Paper recovery quote cap finished', wib.format(end), 'WIB');
}

await main();
await browser?.close();
