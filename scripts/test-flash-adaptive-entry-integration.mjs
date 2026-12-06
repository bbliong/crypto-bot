import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as flush } from 'node:timers/promises';
import { FlashSyndicateRunner } from './run-flash-syndicate.ts';
import { DEV_HOLDING_BAND_DEFAULTS as bandDefaults, positionHoldSeconds } from './flash-dev-holding-band.mjs';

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

function bandFixture(t, pct = 61.4, config = { devHoldingBand: bandDefaults }) {
  const f = fixture(t);
  if (config !== null) writeFileSync(join(f.dataDir, 'adaptive-behavior-config.json'), JSON.stringify(config));
  delete f.runner.checkTokenSecurityOnce; // Exercise the production GMGN security parser.
  f.security = { dev: {}, holders: [], bundler: { bundler_count: 4 },
    stat: { creator_hold_rate: pct, creator_created_count: 2 } };
  const evaluate = f.runner.page.evaluate;
  f.runner.page.evaluate = async (callback, input) => {
    if (input?.m) return f.security;
    const result = await evaluate(callback, input);
    if (input?.inputLamports && result.quote) {
      result.quote.outAmount = String(Math.floor(Number(input.inputLamports) / 1e9 * f.runner.solPriceUsd / result.impliedPriceUsd * 1e6));
    }
    return result;
  };
  f.tracker.leadMmBuySol = 0;
  f.shadows = [];
  f.runner.startShadowRejectedWatch = params => f.shadows.push(params);
  f.runner.triggerAutoPromoteAsync = () => {};
  f.gate = () => f.runner.checkTokenSecurity('TEST_MINT', f.tracker.poolCreatedAtMs, f.tracker);
  return f;
}

for (const [pct, expected] of [[55, 'NORMAL'], [61.4, 'BAND'], [70, 'BAND'], [70.1, 'REJECT'], [100, 'REJECT']]) {
  test(`production pre-entry security gate classifies ${pct}% as ${expected}`, async t => {
    const f = bandFixture(t, pct);
    const security = await f.gate();
    assert.equal(security.safe, expected !== 'REJECT');
    if (expected === 'REJECT') assert.match(security.reason, /DEV_HOLDING_EXCESSIVE/);
    assert.equal(Boolean(f.tracker.devHoldingBand), expected === 'BAND');
    if (expected === 'BAND') assert.equal(f.tracker.devHoldingBand.devHoldingPct, pct);
  });
}

for (const [label, config] of [['missing file', null], ['missing key', { enableD1: true }],
  ['disabled', { devHoldingBand: { ...bandDefaults, enabled: false } }]]) {
  test(`61.4% keeps the legacy rejection with ${label}`, async t => {
    const f = bandFixture(t, 61.4, config);
    assert.match((await f.gate()).reason, /DEV_HOLDING_EXCESSIVE/);
    assert.equal(f.tracker.devHoldingBand, undefined);
  });
}

for (const source of ['fractional rate', 'creator token balance', 'holder balance']) {
  test(`exactly 55% from ${source} stays normal despite floating-point conversion`, async t => {
    const f = bandFixture(t, 0);
    if (source === 'fractional rate') f.security.stat.creator_hold_rate = 0.55;
    if (source === 'creator token balance') f.security.dev.creator_token_balance = '550000000';
    if (source === 'holder balance') f.security.holders = [{ address: 'creator', is_creator: true, balance: '550000000' }];
    const result = await f.runner.checkTokenSecurityOnce('TEST_MINT', f.tracker);
    assert.equal(result.safe, true);
    assert.equal(result.devPct, 55);
    assert.equal(f.tracker.devHoldingBand, undefined);
  });
}

test('band entry halves the actual quote/order stake, persists its class through restart and trades.jsonl', async t => {
  const f = bandFixture(t);
  assert.equal((await f.gate()).safe, true);
  f.runner.settings.dryRun = false;
  f.runner.settings.activeRealLane = 'lane5';
  let order;
  f.runner.liveAdapter.submitSwapOrder = async (_page, input) => { order = input; return { ok: false, error: 'TEST_ONLY' }; };
  const task = f.enter();
  await flush();
  assert.equal(f.quotes.length, 0);
  t.mock.timers.tick(9_999); await flush();
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  t.mock.timers.tick(1); await flush(); await task;
  const pos = f.runner.lanes.lane5.openPosition;
  assert.ok(order);
  assert.equal(pos.stakeUsd, 2.5);
  assert.equal(order.amountBaseUnits, String(Math.floor(pos.stakeSol * 1e9)));
  assert.equal(f.quotes[0].input.inputLamports, String(Math.floor(2.5 / f.runner.solPriceUsd * 1e9)));
  assert.equal(pos.entryClass, 'DEV_HOLDING_BAND');
  assert.equal(pos.devHoldingPct, 61.4);
  assert.equal(pos.behaviorState.selectedClass, 'DEV_HOLDING_BAND');
  assert.equal(pos.behaviorState.entryClass, pos.entryClass);
  assert.equal(pos.behaviorState.devHoldingPct, 61.4);
  assert.equal(pos.behaviorState.effectiveParams.stakeUsd, 2.5);
  assert.equal(pos.behaviorState.effectiveParams.hardTimeoutSeconds, 60);
  assert.equal(pos.behaviorState.effectiveParams.tpPercent, f.runner.adaptivePolicy.tpPercent);
  assert.equal(pos.behaviorState.effectiveParams.stopLossPercent, f.runner.adaptivePolicy.stopLossPercent);
  for (const id of ['lane1', 'lane2', 'lane3', 'lane4']) assert.equal(f.runner.lanes[id].openPosition, null);

  // Reloading policy must not erase or lengthen the persisted band cap.
  writeFileSync(join(f.dataDir, 'flash-adaptive-policy.json'), '{"hardTimeoutSeconds":500}');
  const restarted = new FlashSyndicateRunner({ dataDir: f.dataDir, dryRun: true });
  assert.deepEqual(restarted.lanes.lane5.openPosition.devHoldingBand, pos.devHoldingBand);
  assert.equal(positionHoldSeconds(restarted.adaptivePolicy.hardTimeoutSeconds, restarted.lanes.lane5.openPosition), 60);
  const quote = { ok: true, quote: { outAmount: String(Math.floor(pos.stakeSol * 1e9)) }, impliedPriceUsd: pos.entryPriceUsd };
  await f.runner.closeLanePosition('lane5', 'TEST_EXIT', pos.entryPriceUsd, 0, 0, quote);
  const saved = JSON.parse(readFileSync(join(f.dataDir, 'trades.jsonl'), 'utf8').trim());
  assert.equal(saved.entryClass, 'DEV_HOLDING_BAND');
  assert.equal(saved.devHoldingPct, 61.4);
  assert.deepEqual(saved.devHoldingBand, pos.devHoldingBand);
  assert.deepEqual(saved.behaviorState, pos.behaviorState);
  assert.equal(saved.stakeUsd, 2.5);
});

test('normal 55% entry retains the full stake and all fixed lanes', async t => {
  const f = bandFixture(t, 55);
  assert.equal((await f.gate()).safe, true);
  const task = f.enter(); await flush();
  t.mock.timers.tick(10_000); await flush(); await task;
  for (const lane of Object.values(f.runner.lanes)) assert.equal(lane.openPosition.stakeUsd, 5);
  assert.equal(f.runner.lanes.lane5.openPosition.entryClass, undefined);
});

test('band does not bypass the burner-dev trap', async t => {
  const f = bandFixture(t);
  f.security.stat.creator_created_count = 1;
  f.security.bundler.bundler_count = 0;
  const result = await f.gate();
  assert.equal(result.safe, false);
  assert.match(result.reason, /SINGLE_TOKEN_BURNER_DEV_TRAP/);
  assert.doesNotMatch(result.reason, /DEV_HOLDING_EXCESSIVE/);
});

test('band without a WS wave remains rejected by the WS gate', async t => {
  const f = bandFixture(t);
  // Security prefetch passes the band; the expired WS gate must still reject.
  await f.runner.checkTokenSecurityOnce('TEST_MINT', f.tracker);
  f.tracker.addBuySol = 0;
  f.tracker.uniqueBuyers.clear();
  f.tracker.poolCreatedAtMs = START - 121_000;
  const result = await f.gate();
  assert.equal(result.safe, false);
  assert.match(result.reason, /ABORTED_OR_NO_BUNDLER_WAVE/);
});

for (const reason of ['BUNDLER_WAVE_NO_LONGER_CONFIRMED', 'POOL_REMOVED_DURING_WAIT', 'POLICY_NO_LONGER_ELIGIBLE']) {
  test(`band cancellation preserves ${reason} and starts the existing shadow watch`, async t => {
    const f = bandFixture(t);
    await f.gate();
    const task = f.enter(); await flush();
    if (reason === 'BUNDLER_WAVE_NO_LONGER_CONFIRMED') f.tracker.uniqueBuyers.clear();
    if (reason === 'POOL_REMOVED_DURING_WAIT') f.tracker.removed = true;
    if (reason === 'POLICY_NO_LONGER_ELIGIBLE') f.runner.adaptivePolicy.allowModeA = false;
    t.mock.timers.tick(10_000); await flush(); await task;
    assert.equal(f.runner.lanes.lane5.openPosition, null);
    assert.equal(f.audit().at(-1).reason, reason);
    assert.equal(f.shadows.at(-1).rejectReason, reason);
  });
}

test('band config is captured per signal and reloaded for the next tracker', async t => {
  const f = bandFixture(t);
  await f.gate();
  writeFileSync(join(f.dataDir, 'adaptive-behavior-config.json'), '{"devHoldingBand":{"enabled":false}}');
  assert.equal((await f.gate()).safe, true);
  const nextTracker = { ...f.tracker, devHoldingBandConfig: undefined, devHoldingBand: undefined };
  assert.match((await f.runner.checkTokenSecurityOnce('TEST_MINT', nextTracker)).reason, /DEV_HOLDING_EXCESSIVE/);
});

test('security recheck still rejects a band token whose dev holding rises above 70%', async t => {
  const f = bandFixture(t);
  await f.gate();
  const task = f.enter(); await flush();
  f.security.stat.creator_hold_rate = 70.1;
  t.mock.timers.tick(10_000); await flush(); await task;
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  assert.match(f.audit().at(-1).reason, /DEV_HOLDING_EXCESSIVE/);
  assert.match(f.shadows.at(-1).rejectReason, /DEV_HOLDING_EXCESSIVE/);
});

test('shorter policy hold wins; a later longer policy cannot remove the band cap', async t => {
  const f = bandFixture(t);
  writeFileSync(join(f.dataDir, 'flash-adaptive-policy.json'), '{"hardTimeoutSeconds":45}');
  f.runner.loadAdaptivePolicy(false);
  await f.gate();
  const task = f.enter(['lane5']);
  t.mock.timers.tick(10_000); await flush(); await task;
  const pos = f.runner.lanes.lane5.openPosition;
  assert.equal(pos.behaviorState.effectiveParams.hardTimeoutSeconds, 45);
  assert.equal(f.runner.evaluatePositionExitTick(pos, pos.entryPriceUsd, pos.entryTime + 45_000, false), 'TIMEOUT_45S');
  writeFileSync(join(f.dataDir, 'flash-adaptive-policy.json'), '{"hardTimeoutSeconds":500}');
  f.runner.loadAdaptivePolicy(false);
  assert.equal(f.runner.evaluatePositionExitTick(pos, pos.entryPriceUsd, pos.entryTime + 60_000, true), 'DEV_HOLDING_BAND_CAP_60S');
});

test('the direct PumpSwap paper comparison also receives the reduced band stake', async t => {
  const f = bandFixture(t);
  await f.gate();
  let direct;
  f.runner.pumpSwapPaper = { enter: async input => { direct = input; } };
  const task = f.enter(['lane5']);
  t.mock.timers.tick(10_000); await flush(); await task;
  assert.equal(direct.stakeUsd, 2.5);
  assert.equal(direct.tracker.devHoldingBand.devHoldingPct, 61.4);
});

test('series stake only reduces lane5 while fixed lanes retain full stake', async t => {
  const f = fixture(t);
  writeFileSync(join(f.dataDir, 'adaptive-behavior-config.json'), JSON.stringify({
    seriesStake: { enabled: true, firstPositionFactor: 0.5 },
  }));
  let direct;
  f.runner.pumpSwapPaper = { enter: async input => { direct = input; } };
  const task = f.enter(); await flush();
  t.mock.timers.tick(10_000); await flush(); await task;
  for (const id of ['lane1', 'lane2', 'lane3', 'lane4']) assert.equal(f.runner.lanes[id].openPosition.stakeUsd, 5);
  assert.equal(f.runner.lanes.lane5.openPosition.stakeUsd, 2.5);
  assert.equal(f.runner.lanes.lane5.openPosition.behaviorState.seriesStakeFactor, 0.5);
  assert.equal(direct.stakeUsd, 2.5);
});

test('the direct PumpSwap comparison multiplies BAND and first-series stake factors', async t => {
  const f = bandFixture(t, 61.4, { devHoldingBand: bandDefaults,
    seriesStake: { enabled: true, firstPositionFactor: 0.5 } });
  await f.gate();
  let direct;
  f.runner.pumpSwapPaper = { enter: async input => { direct = input; } };
  const task = f.enter(['lane5']);
  t.mock.timers.tick(10_000); await flush(); await task;
  assert.equal(direct.stakeUsd, 1.25);
  assert.equal(f.runner.lanes.lane5.openPosition.stakeUsd, 1.25);
});

test('shared security enrichment without tracker survives a later empty response at lane5 entry', async t => {
  const f = bandFixture(t, 20);
  f.security.dev.creator_address = 'creator-from-shared-fetch';
  assert.equal((await f.runner.checkTokenSecurityOnce('TEST_MINT')).safe, true);
  assert.equal(f.tracker.creatorId, 'creator-from-shared-fetch');
  delete f.tracker.creatorId; // A replacement signal tracker still uses the mint cache.
  f.security.dev.creator_address = '';
  const task = f.enter();
  await flush(); t.mock.timers.tick(10_000); await flush(); await task;
  assert.equal(f.runner.lanes.lane5.openPosition.behaviorState.creatorId, 'creator-from-shared-fetch');
  assert.equal(f.runner.lanes.lane1.openPosition.behaviorState, undefined);
});

test('creator arriving during the waited security refresh is recorded before opening', async t => {
  const f = bandFixture(t, 61.4);
  assert.equal((await f.gate()).safe, true);
  f.security.holders = [{ is_creator: true }, { address: '  late-creator  ', maker_token_tags: ['creator'] }];
  const task = f.enter(['lane5']);
  t.mock.timers.tick(10_000); await flush(); await task;
  const pos = f.runner.lanes.lane5.openPosition;
  assert.equal(pos.behaviorState.creatorId, 'late-creator');
  assert.equal(pos.devHoldingBand.devHoldingPct, 61.4);
});

const FACTORY_CREATOR = 'B78Yg9HB2aZSBPjSc77VQGzzPeBCnxwPq6SBZT9FxkYt';
const FACTORY_CONFIG = { enabled: true, wallets: [FACTORY_CREATOR], freshPoolAgeCapSeconds: 60,
  freshMaxEntryPoolAgeSeconds: 60, reentryPoolAgeCapSeconds: 150, starterSkipEnabled: true, starterSkipMaxPoolAgeSeconds: 60 };
const FACTORY_DAMM_PROGRAM = 'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG';
const FACTORY_PUMP_PROGRAM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
function factoryFixture(t, { age = 24, creator = FACTORY_CREATOR, config = FACTORY_CONFIG, program = FACTORY_PUMP_PROGRAM, quoteHook } = {}) {
  const f = fixture(t, quoteHook);
  f.tracker.creatorId = creator;
  f.tracker.poolCreatedAtMs = START - age * 1000;
  if (config !== null) writeFileSync(join(f.dataDir, 'adaptive-behavior-config.json'), JSON.stringify({ factoryGuard: config }));
  f.shadows = [];
  f.runner.startShadowRejectedWatch = event => f.shadows.push(event);
  f.owners = [];
  // Exercise the production resolver/cache with a controlled RPC transport.
  f.runner.factoryVenueResolver.readOwner = async pool => { f.owners.push(pool); return program; };
  return f;
}

test('fresh factory tagging caps Blip at pool age 60, persists through restart and leaves fixed lanes alone', async t => {
  const f = factoryFixture(t);
  const task = f.enter(); await flush();
  t.mock.timers.tick(10_000); await flush(); await task;
  const pos = f.runner.lanes.lane5.openPosition;
  assert.equal(pos.poolCreatedAtMs, START - 24_000);
  assert.equal(pos.behaviorState.factoryPool, true);
  assert.equal(pos.behaviorState.factoryExitCapSeconds, 60);
  assert.equal(pos.behaviorState.factoryVenueProgram, FACTORY_PUMP_PROGRAM);
  assert.equal(f.runner.lanes.lane1.openPosition.behaviorState, undefined);
  assert.equal(f.runner.positionPoolAgeExitCapSeconds(pos, 100), 60);
  assert.equal(f.runner.evaluatePositionExitTick(pos, pos.entryPriceUsd, START + 35_999, true), null);
  assert.equal(f.runner.evaluatePositionExitTick(pos, pos.entryPriceUsd, START + 36_000, true), 'POOL_AGE_CAP_60S');
  const restored = new FlashSyndicateRunner({ dataDir: f.dataDir, dryRun: true });
  assert.equal(restored.lanes.lane5.openPosition.behaviorState.factoryExitCapSeconds, 60);
  assert.equal(restored.positionPoolAgeExitCapSeconds(restored.lanes.lane5.openPosition, 100), 60);
  assert.deepEqual(f.owners, ['TEST_PAIR']);
});

for (const [label, options] of [['missing config', { config: null }],
  ['invalid config', { config: { ...FACTORY_CONFIG, freshPoolAgeCapSeconds: '60' } }],
  ['disabled config', { config: { ...FACTORY_CONFIG, enabled: false } }],
  ['other creator', { creator: 'other' }], ['unknown creator', { creator: undefined }]]) {
  test(`factory guard preserves normal entry with ${label}`, async t => {
    const f = factoryFixture(t, { ...options, age: 65 });
    if (label === 'unknown creator') delete f.tracker.creatorId;
    const task = f.enter(['lane5']); t.mock.timers.tick(10_000); await flush(); await task;
    const pos = f.runner.lanes.lane5.openPosition;
    assert.ok(pos); assert.equal(pos.behaviorState.factoryPool, undefined);
    assert.equal(f.runner.positionPoolAgeExitCapSeconds(pos, 100), 100);
    assert.equal(f.owners.length, 0);
  });
}

for (const [age, expectedQuotes] of [[61, 0], [55, 0]]) {
  test(`factory age ${age}s is rejected before quote, including crossing 60 during wait`, async t => {
    const f = factoryFixture(t, { age });
    const task = f.enter(['lane5']); t.mock.timers.tick(10_000); await flush(); await task;
    assert.equal(f.runner.lanes.lane5.openPosition, null);
    assert.equal(f.audit().at(-1).reason, 'FACTORY_ENTRY_TOO_OLD');
    assert.equal(f.quotes.length, expectedQuotes);
  });
}

test('factory age is rechecked after quote latency and exact rejection reason is preserved', async t => {
  const f = factoryFixture(t, { age: 49, quoteHook: result => { t.mock.timers.tick(2000); return result; } });
  const task = f.enter(['lane5']); t.mock.timers.tick(10_000); await flush(); await task;
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  assert.equal(f.audit().at(-1).reason, 'FACTORY_ENTRY_TOO_OLD');
});

test('factory DAMM starter is rejected from RPC owner despite a PumpSwap GMGN label; fixed lanes still buy', async t => {
  const f = factoryFixture(t, { program: FACTORY_DAMM_PROGRAM });
  const task = f.enter(); await flush(); t.mock.timers.tick(10_000); await flush(); await task;
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  assert.ok(f.runner.lanes.lane1.openPosition);
  assert.equal(f.audit().at(-1).reason, 'FACTORY_STARTER_SKIP');
  assert.equal(f.shadows.at(-1).rejectReason, 'FACTORY_STARTER_SKIP');
  assert.deepEqual(f.owners, ['TEST_PAIR']);
});

test('unavailable factory venue cancels lane5 conservatively instead of trusting the quote label', async t => {
  const f = factoryFixture(t, { program: null });
  const task = f.enter(['lane5']); t.mock.timers.tick(10_000); await flush(); await task;
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  assert.equal(f.audit().at(-1).reason, 'FACTORY_VENUE_UNAVAILABLE');
});

test('BAND factory keeps reduced stake and the stricter pool-age deadline', async t => {
  const f = bandFixture(t);
  writeFileSync(join(f.dataDir, 'adaptive-behavior-config.json'), JSON.stringify({ devHoldingBand: bandDefaults, factoryGuard: FACTORY_CONFIG }));
  f.security.dev.creator_address = FACTORY_CREATOR;
  f.runner.factoryVenueResolver.readOwner = async () => FACTORY_PUMP_PROGRAM;
  const task = f.enter(['lane5']); t.mock.timers.tick(10_000); await flush(); await task;
  const pos = f.runner.lanes.lane5.openPosition;
  assert.equal(pos.stakeUsd, 2.5);
  assert.equal(pos.behaviorState.factoryPool, true);
  assert.equal(pos.behaviorState.factoryExitCapSeconds, 60);
  assert.equal(pos.devHoldingBand.timeoutCapSeconds, 60);
  assert.equal(f.runner.evaluatePositionExitTick(pos, pos.entryPriceUsd, pos.poolCreatedAtMs + 60_000, true), 'POOL_AGE_CAP_60S');
});

test('creator resolved while BUY quote is pending still activates factory starter rejection', async t => {
  let resolveQuote;
  const f = factoryFixture(t, { creator: 'unknown-yet', program: FACTORY_DAMM_PROGRAM,
    quoteHook: result => new Promise(resolve => { resolveQuote = () => resolve(result); }) });
  const task = f.enter(['lane5']); t.mock.timers.tick(10_000); await flush();
  assert.equal(f.quotes.length, 1);
  f.tracker.creatorId = FACTORY_CREATOR;
  resolveQuote(); await flush(); await task;
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  assert.equal(f.audit().at(-1).reason, 'FACTORY_STARTER_SKIP');
});

test('factory guard preserves anti-decoy retry and resolves only the intended entry pool', async t => {
  const f = factoryFixture(t, { quoteHook: (result, attempt) => {
    if (attempt === 1) result.routeData.quote.routePlan[0].swapInfo.ammKey = 'METEORA_DECOY';
    return result;
  } });
  const task = f.enter(['lane5']); t.mock.timers.tick(10_000); await flush();
  assert.equal(f.quotes.length, 1);
  assert.deepEqual(f.owners, []);
  t.mock.timers.tick(2500); await flush(); await task;
  assert.equal(f.runner.lanes.lane5.openPosition.behaviorState.factoryPool, true);
  assert.deepEqual(f.owners, ['TEST_PAIR']);
  assert.equal(f.quotes.length, 2);
});
