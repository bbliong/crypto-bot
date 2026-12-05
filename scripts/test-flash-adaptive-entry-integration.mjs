import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as flush } from 'node:timers/promises';
import { FlashSyndicateRunner } from './run-flash-syndicate.ts';

const START = 1_800_000_000_000;
function fixture(t, quoteHook) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: START });
  const root = mkdtempSync(join(tmpdir(), 'adaptive-entry-test-'));
  const dataDir = join(root, 'follower-flash');
  mkdirSync(dataDir);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const runner = new FlashSyndicateRunner({ dataDir, dryRun: true, stakeUsd: 5 });
  runner.logActivity = () => {};
  runner.isRunning = true;
  runner.guardStore.config.enabled = true;
  runner.settings.enabled = true;
  runner.adaptivePolicy.allowModeA = true;
  runner.adaptivePolicy.pauseEntries = false;
  runner.adaptivePolicy.wsGateMaxPoolAgeSeconds = 120;
  runner.adaptivePolicy.maxPoolAgeSeconds = 640;
  runner.startPositionMonitoring = () => {};
  runner.startPriceSnapshotPoller = () => {};
  runner.ensureTokenSubscribed = async () => {};
  runner.checkTokenSecurityOnce = async () => ({ safe: true });
  const tracker = { mint: 'TEST_MINT', poolCreatedAtMs: START - 8_000, initLpPct: 50,
    currentLpPct: 20, isPumpSwap: true, pumpSwapPoolAddress: 'TEST_PAIR', removed: false,
    addBuySol: 25, addSellSol: 0, uniqueBuyers: new Set(Array.from({ length: 18 }, (_, i) => `${i}`)),
    syndicateBundlers: new Set(), seenHashes: new Set() };
  runner.wsPoolTrackers.set('TEST_MINT', tracker);
  const quotes = [];
  runner.page = { isClosed: () => false, evaluate: async (_callback, input) => {
    if (typeof input === 'string') return { status: 200, code: 0, address: 'TEST_PAIR' };
    quotes.push({ requestedAtMs: Date.now(), input });
    const price = quotes.length === 1 ? 0.1 : 0.2;
    const result = { ok: true, status: 200, latencyMs: 0, resolvedPairAddress: 'TEST_PAIR',
      routeData: { quote: { routePlan: [{ swapInfo: { ammKey: 'TEST_PAIR', label: 'Pump.fun Amm' } }] } },
      impliedPriceUsd: price, quote: { outDecimals: 6, outAmount: String(5 / price * 1e6), exchange: 'PumpSwap' } };
    return quoteHook ? quoteHook(result, quotes.length, tracker) : result;
  } };
  const enter = (targets = ['lane1', 'lane2', 'lane3', 'lane4', 'lane5'], allowRealOrder = true) =>
    runner.executeParallelEntry('TEST_MINT', 'TEST', 8, 8, '⚡ WS CONFIRMED (+8s)', 'Test token', tracker.poolCreatedAtMs, 'MODE_A', targets, undefined, allowRealOrder);
  const audit = () => readFileSync(join(dataDir, 'adaptive-entry-waits.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  const agePaper = () => readFileSync(join(dataDir, 'adaptive-pool-age-paper.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  return { runner, tracker, quotes, enter, audit, agePaper, dataDir };
}

test('fixed lanes buy immediately; Adaptive buys at least 10 seconds later using a fresh route', async t => {
  const f = fixture(t);
  const task = f.enter();
  await flush();
  for (const id of ['lane1', 'lane2', 'lane3', 'lane4']) {
    assert.equal(f.runner.lanes[id].openPosition.entryTime, START);
    assert.equal(f.runner.lanes[id].openPosition.entryPriceUsd, 0.1);
  }
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  assert.equal(f.quotes.length, 1);
  t.mock.timers.tick(9_999); await flush();
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  t.mock.timers.tick(1); await flush(); await task;
  const pos = f.runner.lanes.lane5.openPosition;
  assert.equal(pos.entryTime, START + 10_000);
  assert.equal(pos.entryPriceUsd, 0.2);
  assert.equal(f.quotes[1].requestedAtMs, START + 10_000);
  assert.equal(pos.adaptiveEntryWait.rulesPassedAtMs, START);
  assert.equal(pos.adaptiveEntryWait.signalToEntryMs, 10_000);
  assert.equal(pos.adaptiveEntryWait.phase, 'ENTERED');
  assert.equal(pos.adaptiveGuard.assignedAtMs, pos.entryTime);
  assert.equal(f.audit().at(-1).phase, 'ENTERED');
  assert.equal(f.runner.pendingAdaptiveEntries.size, 0);
  assert.equal(pos.behaviorState.creatorId, null);
  assert.equal(pos.behaviorState.effectiveParams.hardTimeoutSeconds, 90);
  assert.equal(f.runner.lanes.lane1.openPosition.behaviorState, undefined);
});

test('LP removed while the fresh quote is pending cancels Adaptive without consuming hold guards', async t => {
  let resolveQuote;
  const f = fixture(t, result => new Promise(resolve => { resolveQuote = () => resolve(result); }));
  const guardBefore = JSON.stringify(f.runner.guardStore.state);
  const task = f.enter(['lane5']);
  t.mock.timers.tick(10_000); await flush();
  assert.equal(f.quotes.length, 1);
  f.tracker.removed = true;
  resolveQuote(); await task;
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  assert.equal(JSON.stringify(f.runner.guardStore.state), guardBefore);
  assert.equal(f.audit().at(-1).reason, 'POOL_REMOVED_DURING_WAIT');
});

test('Adaptive paper recovery uses its valid SELL quote and preserves the exit audit', async t => {
  const f = fixture(t);
  writeFileSync(join(f.dataDir, '..', 'follower-dev-watcher-state.json'), JSON.stringify({
    active: true, target: { mint: 'TEST_MINT', devWallet: 'creator-at-entry', fundingWallet: 'unrelated' },
  }));
  const evaluate = f.runner.page.evaluate;
  const candle = (time, close) => ({ time, close, amount: 10, volume: close * 1e-8 });
  f.runner.page.evaluate = (callback, input) => typeof input === 'string' ? {
    list: [candle(START + 2_000, 160_000_000), candle(START + 7_000, 90_000_000)],
    _debug_tpool: { pool_address: 'OTHER_CHART_POOL' },
  } : evaluate(callback, input);
  f.runner.startShadowRejectedWatch = () => {};
  f.runner.triggerAutoPromoteAsync = () => {};
  f.runner.quoteExitRoute = async () => assert.fail('Recovery should reuse the valid paper quote');
  const task = f.enter(['lane5']);
  t.mock.timers.tick(10_000); await flush(); await task;

  const lane = f.runner.lanes.lane5;
  const pos = lane.openPosition;
  assert.equal(pos.adaptiveDumpRecovery.chartPool, 'OTHER_CHART_POOL');
  assert.ok(Math.abs(pos.adaptiveDumpRecovery.targetPriceUsd - 0.142) < 1e-10);
  const quote = { ok: true, quote: { outAmount: '51000000' }, impliedPriceUsd: 0.13 };
  await f.runner.checkDumpRecoveryExit(pos, pos, quote);
  assert.equal(lane.openPosition, pos);
  await f.runner.checkDumpRecoveryExit(pos, pos, { ...quote, impliedPriceUsd: 0.145 });
  await flush();

  assert.equal(lane.openPosition, null);
  const saved = JSON.parse(readFileSync(join(f.dataDir, 'trades.jsonl'), 'utf8').trim());
  assert.equal(saved.behaviorState.creatorId, 'creator-at-entry');
  assert.equal(saved.behaviorState.creatorSource, 'DEV_WATCHER');
  assert.deepEqual(saved.behaviorState, pos.behaviorState);
  assert.equal(saved.behaviorState.seriesPos, 1);
  assert.equal(saved.behaviorState.regimeFlag, 'UNKNOWN');
  assert.equal(saved.behaviorState.selectedClass, 'CURRENT_POLICY');
  assert.equal(lane.closedTrades[0].exitReason, 'DUMP_RECOVERY_70');
  assert.equal(lane.closedTrades[0].exitPriceUsd, 0.145);
  assert.equal(lane.closedTrades[0].adaptiveDumpRecovery.chartPool, 'OTHER_CHART_POOL');
});

test('Jupiter label can conceal a mismatched pool, and Adaptive retries until the actual pool matches', async t => {
  const f = fixture(t, (result, attempt) => {
    result.quote.exchange = 'jupiter';
    if (attempt === 1) result.routeData.quote.routePlan[0].swapInfo.ammKey = 'METEORA_POOL';
    return result;
  });
  const task = f.enter(['lane5']);
  t.mock.timers.tick(10_000); await flush();
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  assert.equal(f.audit().at(-1).lastQuoteRoute.pools[0], 'METEORA_POOL');
  assert.equal(f.audit().at(-1).firstValidQuoteAtMs, undefined);
  t.mock.timers.tick(2_500); await flush(); await task;
  assert.equal(f.runner.lanes.lane5.openPosition.poolAddress, 'TEST_PAIR');
  assert.equal(f.audit().at(-1).firstValidQuoteAtMs, START + 12_500);
  assert.equal(f.audit().at(-1).quoteAttempts, 2);
});

test('direct paper quote runs alongside the GMGN buy and does not delay its entry', async t => {
  const f = fixture(t);
  let directStartedAt;
  let resolveDirect;
  f.runner.pumpSwapPaper = { enter: () => {
    directStartedAt = Date.now();
    return new Promise(resolve => { resolveDirect = resolve; });
  } };
  const task = f.enter(['lane5']);
  t.mock.timers.tick(10_000); await flush();
  assert.equal(directStartedAt, START + 10_000);
  assert.equal(f.quotes[0].requestedAtMs, directStartedAt);
  assert.equal(f.runner.lanes.lane5.openPosition.entryTime, directStartedAt);
  resolveDirect();
  await task;
});

test('ALL_REAL keeps one immediate physical buy and a delayed Adaptive paper comparison', async t => {
  const f = fixture(t);
  f.runner.settings.dryRun = false;
  f.runner.settings.activeRealLane = 'ALL_REAL';
  let orders = 0;
  f.runner.liveAdapter.submitSwapOrder = async () => { orders++; return { ok: false, error: 'TEST_ORDER' }; };
  const task = f.enter(); await flush();
  assert.equal(orders, 1);
  t.mock.timers.tick(10_000); await flush(); await task;
  assert.equal(orders, 1);
  assert.equal(f.runner.lanes.lane5.openPosition.entryTime, START + 10_000);
});

test('a real order selected on Lane 5 is submitted only after the wait and fresh quote', async t => {
  const f = fixture(t);
  f.runner.settings.dryRun = false;
  f.runner.settings.activeRealLane = 'lane5';
  let orders = 0;
  f.runner.liveAdapter.submitSwapOrder = async () => { orders++; return { ok: false, error: 'TEST_ORDER' }; };
  const task = f.enter(); await flush();
  assert.equal(orders, 0);
  t.mock.timers.tick(10_000); await flush(); await task;
  assert.equal(orders, 1);
  assert.equal(f.runner.lanes.lane5.openPosition.entryPriceUsd, 0.2);
});

test('a paper-only lead can never submit a real order from a fixed or Adaptive lane', async t => {
  const f = fixture(t);
  f.runner.settings.dryRun = false;
  f.runner.settings.activeRealLane = 'ALL_REAL';
  let orders = 0;
  f.runner.liveAdapter.submitSwapOrder = async () => { orders++; return { ok: false }; };
  const task = f.enter(['lane1', 'lane5'], false);
  await flush();
  t.mock.timers.tick(10_000); await flush(); await task;
  assert.equal(orders, 0);
  assert.ok(f.runner.lanes.lane1.openPosition);
  assert.ok(f.runner.lanes.lane5.openPosition);
});

test('a younger verified PumpSwap pool gets a paper quote without opening the main lane', async t => {
  const f = fixture(t);
  f.tracker.poolCreatedAtMs = START - 90_000;
  f.runner.adaptivePolicy.maxPoolAgeSeconds = 100;
  const exactPoolCreatedAtMs = START - 75_000;
  f.runner.loadPumpSwapPoolBirth = async () => ({ createdAtMs: exactPoolCreatedAtMs, signature: 'CREATE_POOL_SIGNATURE' });
  f.runner.pumpSwapPaper = { enter: async ({ audit, tracker, check }) => {
    assert.equal(audit.scenario, 'PUMPSWAP_POOL_AGE');
    assert.equal(tracker.poolCreatedAtMs, exactPoolCreatedAtMs);
    assert.equal(check(), undefined);
    return Date.now();
  } };
  const guardBefore = JSON.stringify(f.runner.guardStore.state);
  const task = f.enter(['lane5']);
  t.mock.timers.tick(10_000); await flush(); await task;

  assert.equal(f.audit().at(-1).reason, 'ADAPTIVE_POOL_AGE_CAP');
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  assert.equal(f.quotes.length, 0);
  assert.equal(JSON.stringify(f.runner.guardStore.state), guardBefore);
  const paper = f.agePaper().at(-1);
  assert.equal(paper.phase, 'ENTERED');
  assert.equal(paper.enteredAtMs, START + 10_000);
  assert.equal(paper.actualPoolCreatedAtMs, exactPoolCreatedAtMs);
});

test('a PumpSwap pool already above the Adaptive cap stays blocked in the comparison', async t => {
  const f = fixture(t);
  f.tracker.poolCreatedAtMs = START - 119_000;
  f.runner.adaptivePolicy.maxPoolAgeSeconds = 100;
  f.runner.loadPumpSwapPoolBirth = async () => ({ createdAtMs: START - 114_000, signature: 'CREATE_POOL_SIGNATURE' });
  f.runner.pumpSwapPaper = { enter: async () => assert.fail('Pool is too old to quote') };
  await f.enter(['lane5']);

  assert.equal(f.audit().at(-1).reason, 'ADAPTIVE_POOL_AGE_CAP');
  assert.equal(f.agePaper().at(-1).reason, 'ADAPTIVE_POOL_AGE_CAP');
  assert.equal(f.agePaper().at(-1).ageAtRejection.observedAgeSeconds, 114);
  assert.equal(f.quotes.length, 0);
});

test('shutdown persists a cancellation and pending Adaptive never requests a quote', async t => {
  const f = fixture(t);
  const task = f.enter(['lane5']);
  await f.runner.stop();
  t.mock.timers.tick(10_000); await task;
  assert.equal(f.quotes.length, 0);
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  assert.equal(f.audit().at(-1).reason, 'RUNNER_STOPPED');
  assert.equal(f.audit().filter(a => a.phase === 'CANCELLED').length, 1);
});

function seedFastRug(f) {
  f.runner.behaviorHistory.observe({ laneId: 'lane5', mint: 'EARLIER', symbol: 'test',
    entryTime: START - 30_000, exitTime: START - 9_000, pnlPercent: -100 });
}

test('D1 from separate config skips only Adaptive, before a real order or guard consumption', async t => {
  const f = fixture(t);
  writeFileSync(join(f.dataDir, 'adaptive-behavior-config.json'), '{"enableD1":true}');
  seedFastRug(f);
  f.runner.settings.dryRun = false;
  f.runner.settings.activeRealLane = 'lane5';
  f.runner.liveAdapter.submitSwapOrder = async () => assert.fail('D1 submitted a real order');
  const before = structuredClone(f.runner.guardStore.state);
  await f.enter();
  assert.ok(f.runner.lanes.lane4.openPosition);
  assert.equal(f.quotes.length, 1);
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  assert.deepEqual(f.runner.guardStore.state, before);
  assert.equal(f.audit().at(-1).reason, 'D1_PREV_SERIES_RUG_CEPAT');
  assert.equal(f.audit().at(-1).phase, 'CANCELLED');

  function next(history) { return history.series('NEXT', 'TEST', START + 60_000); }
  assert.deepEqual(next(f.runner.behaviorHistory),
    { seriesKey: 'test', seriesPos: 3, prevSeriesOutcome: null, prevSeriesPnl: null });
  const restarted = new FlashSyndicateRunner({ dataDir: f.dataDir, dryRun: true });
  restarted.behaviorHistory.observe({ laneId: 'lane5', mint: 'EARLIER', symbol: 'test',
    entryTime: START - 30_000, exitTime: START - 9_000, pnlPercent: -100 });
  assert.deepEqual(next(restarted.behaviorHistory), next(f.runner.behaviorHistory));
});

test('D1 defaults off even when a policy contains enableD1', async t => {
  const f = fixture(t);
  seedFastRug(f);
  f.runner.adaptivePolicy.enableD1 = true;
  const task = f.enter(['lane5']);
  t.mock.timers.tick(10_000); await flush(); await task;
  assert.equal(f.audit().at(-1).phase, 'ENTERED');
  assert.equal(f.runner.lanes.lane5.openPosition.behaviorState.prevSeriesOutcome, 'RUG_CEPAT');
});

test('D1 rechecks a predecessor that finishes while the fresh BUY quote is in flight', async t => {
  let resolve;
  const f = fixture(t, quote => new Promise(r => { resolve = () => r(quote); }));
  writeFileSync(join(f.dataDir, 'adaptive-behavior-config.json'), '{"enableD1":true}');
  const previous = { laneId: 'lane5', mint: 'EARLIER', symbol: 'test', entryTime: START - 5_000 };
  f.runner.behaviorHistory.observe(previous);
  const task = f.enter(['lane5']);
  t.mock.timers.tick(10_000); await flush();
  f.runner.behaviorHistory.observe({ ...previous, exitTime: Date.now(), pnlPercent: -100 });
  resolve(); await task;
  assert.equal(f.audit().at(-1).reason, 'D1_PREV_SERIES_RUG_CEPAT');
  assert.equal(f.runner.lanes.lane5.openPosition, null);
});

test('a policy loaded during restart preserves the open snapshot and the archived predecessor', async t => {
  const f = fixture(t);
  f.tracker.creatorId = 'gmgn-creator';
  writeFileSync(join(f.dataDir, '..', 'follower-dev-watcher-state.json'), JSON.stringify({
    active: true, target: { mint: 'OTHER_MINT', devWallet: 'wrong-wallet' },
  }));
  const task = f.enter(['lane5']);
  t.mock.timers.tick(10_000); await flush(); await task;
  const state = f.runner.lanes.lane5.openPosition.behaviorState;
  assert.equal(state.creatorId, 'gmgn-creator');
  assert.equal(state.creatorSource, 'GMGN');

  writeFileSync(join(f.dataDir, 'flash-adaptive-policy.json'), '{"regime":"TEST_RELOAD"}');
  const archive = join(f.dataDir, 'archive');
  mkdirSync(archive);
  writeFileSync(join(archive, 'trades.jsonl'), JSON.stringify({ laneId: 'lane5', symbol: 'TEST',
    mint: 'ARCHIVED', entryTime: START - 100_000, exitTime: START - 90_000, pnlPercent: -100 }) + '\n');
  const restored = new FlashSyndicateRunner({ dataDir: f.dataDir, dryRun: true });
  assert.deepEqual(restored.lanes.lane5.openPosition.behaviorState, state);
  assert.equal(restored.behaviorHistory.series('NEXT', 'test', Date.now() + 1).seriesPos, 3);
  assert.equal(restored.behaviorHistory.series('NEXT', 'test', Date.now() + 1).prevSeriesOutcome, null);
});
