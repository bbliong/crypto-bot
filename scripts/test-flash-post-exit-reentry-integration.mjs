import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as flush } from 'node:timers/promises';
import { FlashSyndicateRunner } from './run-flash-syndicate.ts';
import { REENTRY_DEFAULTS } from './flash-post-exit-reentry.mjs';
import { DEV_HOLDING_BAND_DEFAULTS, positionHoldSeconds } from './flash-dev-holding-band.mjs';

const START = 1_800_000_000_000;
const MINT = 'REENTRY_MINT';
function fixture(t, { config = REENTRY_DEFAULTS, band = false, guards = false, seriesStake, symbol = 'TEST' } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: START });
  const root = mkdtempSync(join(tmpdir(), 'reentry-integration-'));
  const dataDir = join(root, 'follower-flash');
  mkdirSync(dataDir);
  const configure = reentry => writeFileSync(join(dataDir, 'adaptive-behavior-config.json'),
    JSON.stringify({ enableD1: false, reentry, devHoldingBand: DEV_HOLDING_BAND_DEFAULTS, seriesStake }));
  configure(config);
  const runner = new FlashSyndicateRunner({ dataDir, dryRun: true, stakeUsd: 5 });
  const logs = [];
  runner.logActivity = (...args) => logs.push(args);
  runner.isRunning = true;
  runner.settings.enabled = true;
  runner.guardStore.config.enabled = guards;
  runner.adaptivePolicy.allowModeA = true;
  runner.adaptivePolicy.pauseEntries = false;
  runner.adaptivePolicy.maxPoolAgeSeconds = 1000;
  runner.adaptivePolicy.wsGateMaxPoolAgeSeconds = 120;
  runner.startPositionMonitoring = () => {};
  runner.startPriceSnapshotPoller = () => {};
  runner.ensureTokenSubscribed = async () => {};
  runner.triggerAutoPromoteAsync = () => {};
  runner.checkTokenSecurityOnce = async () => ({ safe: true });
  const tracker = { mint: MINT, poolCreatedAtMs: START - 8000, initLpPct: 50, currentLpPct: 20,
    initPostLeadMm: false, isPumpSwap: true, pumpSwapPoolAddress: 'TEST_PAIR', removed: false,
    addBuySol: 25, addSellSol: 0, leadMmBuySol: 0, buyCount: 1, sellCount: 0,
    uniqueBuyers: new Set(Array.from({ length: 18 }, (_, i) => `${i}`)), syndicateBundlers: new Set(), seenHashes: new Set(),
    ...(band ? { devHoldingBand: { ...DEV_HOLDING_BAND_DEFAULTS, entryClass: 'DEV_HOLDING_BAND', devHoldingPct: 61.4 } } : {}),
  };
  runner.wsPoolTrackers.set(MINT, tracker);
  const quotes = [];
  const market = { price: 0.1, hook: null };
  const page = { isClosed: () => false, evaluate: async (_cb, input) => {
    if (typeof input === 'string') return { status: 200, code: 0, address: 'TEST_PAIR' };
    const stake = Number(input.inputLamports) / 1e9 * runner.solPriceUsd;
    const result = { ok: true, status: 200, latencyMs: 0, resolvedPairAddress: 'TEST_PAIR',
      routeData: { quote: { routePlan: [{ swapInfo: { ammKey: 'TEST_PAIR', label: 'Pump.fun Amm' } }] } },
      impliedPriceUsd: market.price,
      quote: { outDecimals: 6, outAmount: String(Math.floor(stake / market.price * 1e6)), exchange: 'PumpSwap' } };
    quotes.push({ at: Date.now(), input, result });
    return market.hook ? market.hook(result, input) : result;
  } };
  runner.page = page;
  const tick = async ms => { t.mock.timers.tick(ms); await flush(); };
  const enter = async (allowRealOrder = true) => {
    const task = runner.executeParallelEntry(MINT, symbol, 8, 8, 'WS CONFIRMED', 'Test', tracker.poolCreatedAtMs,
      'MODE_A', ['lane5'], Date.now(), allowRealOrder);
    await tick(10_000); await task;
    // Production releases the original tracker after all entry branches finish.
    runner.wsPoolTrackers.delete(MINT);
    assert.ok(runner.lanes.lane5.openPosition);
  };
  const close = async (pct = 20, reason = 'DUMP_RECOVERY_70') => {
    const pos = runner.lanes.lane5.openPosition;
    delete pos.simRawBaseUnits;
    const exitPrice = pos.entryPriceUsd * (1 + pct / 100);
    market.price = exitPrice;
    const quote = { ok: true, impliedPriceUsd: exitPrice, quote: { outAmount: String(Math.round(pos.stakeSol * (1 + pct / 100) * 1e9)) } };
    await runner.closeLanePosition('lane5', reason, exitPrice, pct, pos.stakeSol * pct / 100, quote);
    await flush();
    return runner.lanes.lane5.closedTrades[0];
  };
  const watch = () => runner.shadowRejectedWatches.get(MINT);
  const trigger = async (gain = 20) => {
    const w = watch();
    market.price = w.reentry.exitPriceUsd * (1 + gain / 100);
    const task = runner.maybeReenterFromShadow(w, market.price);
    await tick(10_000); await task;
  };
  const audit = () => readFileSync(join(dataDir, 'adaptive-entry-waits.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  t.after(async () => {
    runner.isRunning = false;
    clearInterval(runner.positionMonitorTimer);
    await flush();
    for (const w of runner.shadowRejectedWatches.values()) {
      clearInterval(w.ammPoller); clearTimeout(w.timer);
    }
    rmSync(root, { recursive: true, force: true });
  });
  return { runner, dataDir, logs, market, quotes, tracker, page, enter, close, watch, trigger, tick, configure, audit };
}

const seriesStakeConfig = { enabled: true, firstPositionFactor: 0.5 };
const poolAgeReentryConfig = { ...REENTRY_DEFAULTS, windowSeconds: 300, maxPoolAgeSeconds: 300 };

async function exitCapFixture(t, { detached, reentry = true, hardTimeoutSeconds = 240 } = {}) {
  const f = fixture(t, { config: poolAgeReentryConfig });
  writeFileSync(join(f.dataDir, 'flash-adaptive-policy.json'), JSON.stringify({
    maxPoolAgeSeconds: 100, hardTimeoutSeconds,
  }));
  f.runner.loadAdaptivePolicy(false);
  await f.enter();
  if (reentry) {
    await f.close();
    await f.tick(140_000 - (Date.now() - f.watch().poolCreatedAtMs));
    await f.trigger();
  } else {
    await f.tick(150_000 - (Date.now() - f.tracker.poolCreatedAtMs));
  }
  const pos = f.runner.lanes.lane5.openPosition;
  assert.equal((Date.now() - pos.poolCreatedAtMs) / 1000, 150);
  delete pos.simRawBaseUnits;
  const quote = { ok: true, impliedPriceUsd: pos.entryPriceUsd,
    quote: { outAmount: String(Math.round(pos.stakeSol * 1e9)) } };
  f.runner.quoteExitRoute = async () => quote;
  if (detached) {
    f.runner.lanes.lane5.openPosition = null;
    f.runner.detachedPositions.push(pos);
  }
  const isOpen = () => detached ? f.runner.detachedPositions.includes(pos)
    : f.runner.lanes.lane5.openPosition === pos;
  const startMonitor = () => FlashSyndicateRunner.prototype.startPositionMonitoring.call(f.runner);
  const lastExit = () => f.runner.lanes.lane5.closedTrades[0];
  return { ...f, pos, quote, isOpen, startMonitor, lastExit };
}

for (const detached of [false, true]) {
  const label = detached ? 'detached' : 'open lane';
  test(`${label} reentry at pool age 150s survives the policy cap and keeps its own timeout/TP/SL`, async t => {
    const f = await exitCapFixture(t, { detached, hardTimeoutSeconds: 60 });
    f.startMonitor();
    await f.tick(500);
    assert.equal(f.isOpen(), true);
    assert.equal(f.runner.evaluatePositionExitTick(f.pos, f.pos.entryPriceUsd, Date.now(), detached), null);
    assert.equal(f.runner.evaluatePositionExitTick(f.pos, f.pos.entryPriceUsd * 3, Date.now(), detached), 'TAKE_PROFIT');
    assert.equal(f.runner.evaluatePositionExitTick(f.pos, f.pos.entryPriceUsd * 0.5, Date.now(), detached), 'STOP_LOSS');
    await f.tick(59_000);
    assert.equal(f.isOpen(), true);
    await f.tick(500);
    assert.equal(f.isOpen(), false);
    assert.equal(f.lastExit().exitReason, 'TIMEOUT_60S');
  });

  test(`${label} reentry at pool age 310s exits with its 300s reason tag`, async t => {
    const f = await exitCapFixture(t, { detached });
    await f.tick(160_000);
    f.startMonitor();
    await f.tick(500);
    assert.equal(f.isOpen(), false);
    assert.equal(f.lastExit().exitReason, 'POOL_AGE_CAP_300S');
    const saved = readFileSync(join(f.dataDir, 'trades.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).at(-1);
    assert.equal(saved.exitReason, 'POOL_AGE_CAP_300S');
  });

  test(`${label} fresh position at pool age 150s still exits at the policy cap 100s`, async t => {
    const f = await exitCapFixture(t, { detached, reentry: false });
    f.startMonitor();
    await f.tick(500);
    assert.equal(f.isOpen(), false);
    assert.equal(f.lastExit().exitReason, 'POOL_AGE_CAP_100S');
  });

  test(`${label} lane4 ignores a reentry cap and retains its existing 60s pool cap`, async t => {
    const f = await exitCapFixture(t, { detached, reentry: false });
    f.pos.laneId = 'lane4';
    f.pos.entryTime = Date.now(); // Keep the fixed lane's hold timeout out of this pool-cap check.
    f.pos.behaviorState.reentryPoolAgeCapSeconds = 300;
    if (!detached) {
      f.runner.lanes.lane5.openPosition = null;
      f.runner.lanes.lane4.openPosition = f.pos;
    }
    f.startMonitor();
    await f.tick(500);
    assert.equal(detached ? f.runner.detachedPositions.includes(f.pos)
      : f.runner.lanes.lane4.openPosition === f.pos, false);
    assert.equal(f.runner.lanes.lane4.closedTrades[0].exitReason, 'POOL_AGE_CAP_60S');
  });

  for (const cap of [undefined, null, 0, -1, NaN, Infinity, '300']) {
    test(`${label} reentry with invalid/missing cap ${String(cap)} retains policy exit cap`, async t => {
      const f = await exitCapFixture(t, { detached });
      f.pos.behaviorState.reentryPoolAgeCapSeconds = cap;
      f.startMonitor();
      await f.tick(500);
      assert.equal(f.isOpen(), false);
      assert.equal(f.lastExit().exitReason, 'POOL_AGE_CAP_100S');
    });
  }

  for (const [age, reentry, expectedExit] of [[150, true, true], [310, true, false], [150, false, false]]) {
    test(`${label} dump-recovery at pool age ${age}s: ${reentry ? 'reentry' : 'fresh'} exit=${expectedExit}`, async t => {
      const f = await exitCapFixture(t, { detached, reentry });
      await f.tick((age - 150) * 1000);
      f.pos.adaptiveDumpRecovery = { targetPriceUsd: f.pos.entryPriceUsd };
      await f.runner.checkDumpRecoveryExit(f.pos, f.pos, f.quote);
      await flush();
      assert.equal(f.isOpen(), !expectedExit);
      if (expectedExit) {
        assert.equal(f.lastExit().exitReason, 'DUMP_RECOVERY_70');
        assert.equal(f.lastExit().exitPriceUsd, f.quote.impliedPriceUsd);
      }
    });
  }
}

test('reentry buys at pool age 150s with its 300s cap and persists the applied cap', async t => {
  const f = fixture(t, { config: poolAgeReentryConfig });
  f.runner.adaptivePolicy.maxPoolAgeSeconds = 100;
  await f.enter();
  assert.equal(f.runner.lanes.lane5.openPosition.behaviorState.reentryPoolAgeCapSeconds, undefined);
  await f.close();
  const w = f.watch();
  // Existing candidates keep the configuration captured at their parent exit.
  f.configure({ ...poolAgeReentryConfig, maxPoolAgeSeconds: 100 });
  await f.tick(140_000 - (Date.now() - w.poolCreatedAtMs));
  await f.trigger(15);
  const pos = f.runner.lanes.lane5.openPosition;
  assert.equal(pos.entryClass, 'REENTRY_1');
  assert.equal((pos.entryTime - pos.poolCreatedAtMs) / 1000, 150);
  assert.equal(pos.behaviorState.reentryPoolAgeCapSeconds, 300);
  assert.equal(pos.behaviorState.effectiveParams.maxPoolAgeSeconds, 100); // Captured global policy stays unchanged.
  assert.equal(pos.adaptiveEntryWait.signalToEntryMs, 10_000);
  const restored = new FlashSyndicateRunner({ dataDir: f.dataDir, dryRun: true });
  assert.equal(restored.lanes.lane5.openPosition.behaviorState.reentryPoolAgeCapSeconds, 300);
  await f.close();
  const saved = readFileSync(join(f.dataDir, 'trades.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).at(-1);
  assert.equal(saved.behaviorState.reentryPoolAgeCapSeconds, 300);
});

for (const ageSeconds of [300, 350]) {
  test(`reentry rejects pool age ${ageSeconds}s with its 300s cap inside a fresh exit window`, async t => {
    const f = fixture(t, { config: poolAgeReentryConfig });
    f.runner.adaptivePolicy.maxPoolAgeSeconds = 100;
    await f.enter();
    await f.tick(ageSeconds * 1000 - (Date.now() - f.tracker.poolCreatedAtMs));
    await f.close();
    const w = f.watch();
    assert.equal(Date.now() - w.reentry.parentExitTime, 0);
    assert.equal(f.runner.reentryWaitBlockReason({ watch: w, candidate: w.reentry }, w.reentry.exitPriceUsd * 1.2),
      'ADAPTIVE_POOL_AGE_CAP');
    await f.trigger();
    assert.equal(f.runner.lanes.lane5.openPosition, null);
    assert.equal(f.audit().filter(row => row.entryClass === 'REENTRY_1').length, 0);
    assert.equal(f.runner.reentryHistory.get(MINT).count, 0);
  });
}

test('fresh entry at pool age 150s still rejects on policy cap 100s despite reentry cap 300s', async t => {
  const f = fixture(t, { config: poolAgeReentryConfig });
  f.runner.adaptivePolicy.maxPoolAgeSeconds = 100;
  f.runner.adaptivePolicy.wsGateMaxPoolAgeSeconds = 180;
  f.tracker.poolCreatedAtMs = Date.now() - 150_000;
  await f.runner.executeParallelEntry(MINT, 'TEST', 150, 150, 'WS CONFIRMED', 'Test',
    f.tracker.poolCreatedAtMs, 'MODE_A', ['lane5'], Date.now());
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  assert.equal(f.quotes.length, 0);
  assert.equal(f.audit().at(-1).reason, 'ADAPTIVE_POOL_AGE_CAP');
  assert.equal(f.audit().at(-1).ageAtRejection.maxPoolAgeSeconds, 100);
});

for (const [label, config] of [['omitted', REENTRY_DEFAULTS], ['null', { ...REENTRY_DEFAULTS, maxPoolAgeSeconds: null }]]) {
  test(`reentry with ${label} cap keeps policy fallback: age 90s accepted, age 150s rejected`, async t => {
    const f = fixture(t, { config });
    f.runner.adaptivePolicy.maxPoolAgeSeconds = 100;
    await f.enter(); await f.close();
    await f.tick(80_000 - (Date.now() - f.watch().poolCreatedAtMs));
    await f.trigger();
    const pos = f.runner.lanes.lane5.openPosition;
    assert.equal(pos.entryClass, 'REENTRY_1');
    assert.equal((pos.entryTime - pos.poolCreatedAtMs) / 1000, 90);
    assert.equal(pos.behaviorState.reentryPoolAgeCapSeconds, 100);
    await f.close();
    await f.tick(150_000 - (Date.now() - f.watch().poolCreatedAtMs));
    await f.trigger();
    assert.equal(f.runner.lanes.lane5.openPosition, null);
    assert.equal(f.runner.reentryHistory.get(MINT).count, 1);
  });
}

for (const phase of ['wait', 'quote']) {
  test(`reentry rechecks its own 300s cap during ${phase}`, async t => {
    const f = fixture(t, { config: poolAgeReentryConfig });
    f.runner.adaptivePolicy.maxPoolAgeSeconds = 100;
    await f.enter();
    await f.tick(285_000 - (Date.now() - f.tracker.poolCreatedAtMs));
    await f.close();
    if (phase === 'quote') f.market.hook = result => { t.mock.timers.tick(5_000); return result; };
    else await f.tick(10_000); // Cross the cap during the mandatory 10s wait.
    await f.trigger();
    assert.equal(f.runner.lanes.lane5.openPosition, null);
    assert.equal(f.runner.reentryHistory.get(MINT).count, 0);
    assert.equal(f.audit().at(-1).phase, 'CANCELLED');
    assert.equal(f.audit().at(-1).reason, 'ADAPTIVE_POOL_AGE_CAP');
  });
}

for (const [label, options, previousCount, ordinal, factor, stake] of [
  ['first fresh position', {}, 0, 1, 0.5, 2.5],
  ['second fresh position', {}, 1, 2, 1, 5],
  ['later fresh position', {}, 2, 3, 1, 5],
  ['unknown series', { symbol: 'SYNDICATE' }, 0, null, 1, 5],
  ['disabled config', { seriesStake: { ...seriesStakeConfig, enabled: false } }, 0, 1, 1, 5],
  ['missing config', { seriesStake: undefined }, 0, 1, 1, 5],
  ['BAND first position', { band: true }, 0, 1, 0.5, 1.25],
  ['custom first factor', { seriesStake: { ...seriesStakeConfig, firstPositionFactor: 0.3 } }, 0, 1, 0.3, 1.5],
]) {
  test(`series stake: ${label} scales the BUY quote/order and persists the effective stake`, async t => {
    const f = fixture(t, { seriesStake: seriesStakeConfig, ...options });
    for (let i = 0; i < previousCount; i++) f.runner.behaviorHistory.observe({
      laneId: 'lane5', mint: `PREVIOUS_${i}`, symbol: 'TEST', entryTime: START - (i + 1) * 100_000,
      exitTime: START - (i + 1) * 100_000 + 10_000, pnlPercent: 20,
    });
    f.runner.settings.dryRun = false;
    f.runner.settings.activeRealLane = 'lane5';
    let order;
    f.runner.liveAdapter.submitSwapOrder = async (_page, input) => {
      order = input;
      return { ok: false, error: 'TEST_ONLY' };
    };
    await f.enter();
    const pos = f.runner.lanes.lane5.openPosition;
    assert.equal(pos.behaviorState.seriesPos, ordinal);
    assert.equal(pos.behaviorState.seriesStakeFactor, factor);
    assert.equal(pos.stakeUsd, stake);
    assert.equal(pos.behaviorState.effectiveParams.stakeUsd, stake);
    assert.equal(f.quotes[0].input.inputLamports, String(Math.floor(stake / f.runner.solPriceUsd * 1e9)));
    assert.equal(pos.tokenAmount, Number(f.quotes[0].result.quote.outAmount) / 1e6);
    assert.ok(Math.abs(pos.tokenAmount * pos.entryPriceUsd - stake) < 0.000001);
    assert.equal(order.amountBaseUnits, String(Math.floor(pos.stakeSol * 1e9)));
    const restored = new FlashSyndicateRunner({ dataDir: f.dataDir, dryRun: true });
    assert.deepEqual(restored.lanes.lane5.openPosition.behaviorState, pos.behaviorState);
    await f.close();
    const saved = JSON.parse(readFileSync(join(f.dataDir, 'trades.jsonl'), 'utf8').trim());
    assert.equal(saved.behaviorState.seriesStakeFactor, factor);
    assert.equal(saved.behaviorState.effectiveParams.stakeUsd, stake);
    assert.equal(saved.stakeUsd, stake);
  });
}

test('series stake exempts REENTRY_1 and REENTRY_2 even when their series position remains one', async t => {
  const f = fixture(t, { seriesStake: seriesStakeConfig, band: true,
    config: { ...REENTRY_DEFAULTS, stakeFactor: 0.8 } });
  await f.enter();
  assert.equal(f.runner.lanes.lane5.openPosition.stakeUsd, 5 * 0.5 * 0.5);
  for (let number = 1; number <= 2; number++) {
    await f.close();
    await f.trigger();
    const pos = f.runner.lanes.lane5.openPosition;
    assert.equal(pos.entryClass, `REENTRY_${number}`);
    assert.equal(pos.behaviorState.seriesPos, 1);
    assert.equal(pos.behaviorState.seriesStakeFactor, 1);
    assert.equal(pos.stakeUsd, 5 * 0.5 * 0.8);
    assert.equal(pos.behaviorState.effectiveParams.stakeUsd, 5 * 0.5 * 0.8);
  }
});

test('production WS shadow trigger waits, buys once, and persists parent markers in state and trades', async t => {
  const f = fixture(t);
  await f.enter();
  const parent = await f.close();
  const w = f.watch();
  assert.equal(w.reentry.number, 1);
  assert.equal(w.reentry.parentExitReason, 'DUMP_RECOVERY_70');
  f.market.price = parent.exitPriceUsd * 1.2;
  const before = f.quotes.length;
  f.runner.recordShadowPriceTick(w, f.market.price);
  f.runner.recordShadowPriceTick(w, f.market.price); // Duplicate frames cannot duplicate buys.
  await f.tick(9999);
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  await f.tick(1);
  const pos = f.runner.lanes.lane5.openPosition;
  assert.equal(pos.entryClass, 'REENTRY_1');
  assert.equal(pos.stakeUsd, 5);
  assert.equal(pos.parentPnl, parent.pnlPercent);
  assert.equal(pos.parentExitReason, parent.exitReason);
  assert.equal(pos.behaviorState.parentPnl, parent.pnlPercent);
  assert.equal(pos.behaviorState.entryClass, 'REENTRY_1');
  assert.equal(pos.behaviorState.selectedClass, 'REENTRY_1');
  // The regular 10s shadow AMM poll is independent of the one fresh entry quote.
  assert.ok(f.quotes.length - before <= 2);
  assert.equal(f.audit().filter(row => row.entryClass === 'REENTRY_1' && row.phase === 'QUOTE_REQUESTED').length, 1);
  assert.equal(f.audit().at(-1).entryClass, 'REENTRY_1');
  assert.equal(f.audit().at(-1).phase, 'ENTERED');
  for (const id of ['lane1', 'lane2', 'lane3', 'lane4']) assert.equal(f.runner.lanes[id].openPosition, null);
  const restarted = new FlashSyndicateRunner({ dataDir: f.dataDir, dryRun: true });
  assert.equal(restarted.reentryHistory.get(MINT).count, 1);
  assert.deepEqual(restarted.lanes.lane5.openPosition.behaviorState, pos.behaviorState);
  const saved = await f.close();
  assert.equal(saved.entryClass, 'REENTRY_1');
  const archive = readFileSync(join(f.dataDir, 'trades.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(archive.at(-1).parentExitReason, parent.exitReason);
  assert.equal(archive.at(-1).parentPnl, parent.pnlPercent);
  assert.ok(f.logs.some(([line]) => line.includes('[REENTRY_1]')));
});

test('production AMM shadow poll also triggers continuation without a WS tick', async t => {
  const f = fixture(t);
  await f.enter(); await f.close();
  f.market.price = f.watch().reentry.exitPriceUsd * 1.2;
  await f.tick(10_000); // AMM shadow poll sees the gain.
  assert.equal(f.runner.pendingAdaptiveEntries.size, 1);
  await f.tick(10_000);
  assert.equal(f.runner.lanes.lane5.openPosition.entryClass, 'REENTRY_1');
});

test('green reentry extends until maxPerMint; count survives restart and all archives', async t => {
  const f = fixture(t);
  await f.enter(); await f.close(); await f.trigger();
  await f.close(10, 'TIMEOUT_45S');
  assert.equal(f.watch().reentry.number, 2);
  await f.trigger();
  assert.equal(f.runner.lanes.lane5.openPosition.entryClass, 'REENTRY_2');
  await f.close();
  assert.equal(f.watch().reentry, null);
  const restored = new FlashSyndicateRunner({ dataDir: f.dataDir, dryRun: true });
  assert.equal(restored.reentryHistory.get(MINT).count, 2);
  f.runner.recordShadowPriceTick(f.watch(), 1000);
  await f.tick(20_000);
  assert.equal(f.runner.lanes.lane5.openPosition, null);
});

for (const [pct, reason] of [[-100, 'RUGPULL_EMERGENCY_LP_REMOVE'], [-50, 'STOP_LOSS'],
  [10, 'LP_REMOVE'], [10, 'NO_ROUTE']]) {
  test(`no continuation after ${pct}% / ${reason}`, async t => {
    const f = fixture(t);
    await f.enter(); await f.close(pct, reason);
    assert.equal(f.watch()?.reentry ?? null, null);
    assert.equal(f.runner.reentryHistory.get(MINT).blocked, true);
    assert.equal(new FlashSyndicateRunner({ dataDir: f.dataDir, dryRun: true }).reentryHistory.get(MINT).blocked, true);
  });
}

test('reentry rug stops the mint forever even if an old shadow checkpoint is restored', async t => {
  const f = fixture(t);
  await f.enter(); await f.close();
  const old = structuredClone(f.watch().reentry);
  await f.trigger(); await f.close(-100, 'RUGPULL_EMERGENCY_LP_REMOVE');
  assert.equal(f.watch().reentry, null);
  f.watch().reentry = old;
  const restored = new FlashSyndicateRunner({ dataDir: f.dataDir, dryRun: true });
  f.runner.reentryHistory = restored.reentryHistory;
  await f.trigger(400);
  assert.equal(f.runner.lanes.lane5.openPosition, null);
});

test('expired window never buys, including when expiry occurs during the 10s wait', async t => {
  const f = fixture(t, { config: { ...REENTRY_DEFAULTS, windowSeconds: 5 } });
  await f.enter(); await f.close();
  await f.trigger();
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  assert.equal(f.audit().at(-1).reason, 'REENTRY_WINDOW_EXPIRED');
});

for (const config of [undefined, { enabled: false }]) {
  test(`missing/disabled configuration keeps exits final (${JSON.stringify(config)})`, async t => {
    const f = fixture(t);
    f.configure(config);
    await f.enter(); await f.close();
    assert.equal(f.watch().reentry, null);
    f.runner.recordShadowPriceTick(f.watch(), 1000);
    await f.tick(20_000);
    assert.equal(f.runner.lanes.lane5.openPosition, null);
  });
}

test('config is read per exit; a change affects the next exit, not an armed candidate', async t => {
  const f = fixture(t);
  await f.enter(); await f.close();
  f.configure({ enabled: false });
  await f.trigger();
  assert.equal(f.runner.lanes.lane5.openPosition.entryClass, 'REENTRY_1');
  await f.close();
  assert.equal(f.watch().reentry, null);
});

test('QSCRIBE regression: position-one profitable exit reenters before its first-symbol window and 100s pool cap', async t => {
  const f = fixture(t, { guards: true, symbol: 'QSCRIBE', seriesStake: seriesStakeConfig });
  f.runner.adaptivePolicy.maxPoolAgeSeconds = 100;
  await f.enter();
  const parent = f.runner.lanes.lane5.openPosition;
  assert.equal(parent.behaviorState.seriesPos, 1);
  assert.equal(parent.adaptiveGuard.firstSymbol, true);
  const firstSymbolUntil = parent.entryTime + 90_000;
  const poolCapAt = parent.poolCreatedAtMs + 100_000;
  assert.ok(firstSymbolUntil + 10_000 > poolCapAt); // The old wait could never leave time for a BUY.
  await f.tick(20_000);
  const closed = await f.close(20, 'TP');
  assert.ok(closed.pnlPercent > 0);
  f.market.price = closed.exitPriceUsd * 1.16;
  f.runner.recordShadowPriceTick(f.watch(), f.market.price);
  await f.tick(9999);
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  await f.tick(1);
  const pos = f.runner.lanes.lane5.openPosition;
  assert.equal(pos.entryClass, 'REENTRY_1');
  assert.ok(pos.entryTime < firstSymbolUntil);
  assert.ok(pos.entryTime < poolCapAt);
  assert.equal(pos.adaptiveGuard.firstSymbol, false);
  assert.equal(pos.adaptiveGuard.postRug, false);
  assert.equal(pos.adaptiveGuard.capSeconds, null);
  assert.equal(pos.behaviorState.seriesPos, 1);
  assert.equal(pos.behaviorState.seriesStakeFactor, 1);
  assert.equal(pos.behaviorState.effectiveParams.stakeUsd, 5);
  assert.equal(f.audit().at(-1).phase, 'ENTERED');
});

test('reentry respects the parent post-rug window without changing the persisted guard', async t => {
    const f = fixture(t, { guards: true });
    f.runner.guardStore.state.pendingPostRug = { mint: 'OTHER', exitTime: START - 1000 };
    await f.enter();
    const pos = f.runner.lanes.lane5.openPosition;
    const until = pos.entryTime + 60_000;
    await f.close();
    const state = structuredClone(f.runner.guardStore.state);
    await f.trigger();
    assert.equal(f.runner.lanes.lane5.openPosition, null);
    assert.deepEqual(f.runner.guardStore.state, state);
    await f.tick(until - Date.now());
    await f.trigger();
    assert.equal(f.runner.lanes.lane5.openPosition.entryClass, 'REENTRY_1');
    assert.equal(f.runner.lanes.lane5.openPosition.adaptiveGuard.firstSymbol, false);
});

test('REENTRY_1 and REENTRY_2 never acquire a first-symbol cap even with unresolved or missing symbol state', async t => {
  const f = fixture(t, { guards: true, symbol: 'SYNDICATE' });
  await f.enter();
  for (let number = 1; number <= 2; number++) {
    await f.close();
    f.runner.guardStore.state.seenSymbols = {};
    f.runner.guardStore.state.seenMints = {};
    await f.trigger();
    const pos = f.runner.lanes.lane5.openPosition;
    assert.equal(pos.entryClass, `REENTRY_${number}`);
    assert.equal(pos.adaptiveGuard.firstSymbol, false);
    assert.equal(pos.adaptiveGuard.capSeconds, null);
    assert.equal(positionHoldSeconds(240, pos), 240);
  }
});

for (const block of ['pause', 'pool-age cap', 'maxPerMint', 'window', 'gain', 'rugged mint', 'post-rug']) {
  test(`first-symbol exemption still retains ${block} before reentry`, async t => {
    const f = fixture(t, { guards: true, config: { ...REENTRY_DEFAULTS, windowSeconds: 20 } });
    await f.enter();
    const parent = f.runner.lanes.lane5.openPosition;
    await f.close();
    if (block === 'pause') f.runner.adaptivePolicy.pauseEntries = true;
    if (block === 'pool-age cap') f.runner.adaptivePolicy.maxPoolAgeSeconds = 1;
    if (block === 'maxPerMint') f.runner.reentryHistory.observe({ laneId: 'lane5', mint: MINT, entryClass: 'REENTRY_2' });
    if (block === 'window') await f.tick(20_001);
    if (block === 'rugged mint') f.runner.reentryHistory.observe({ laneId: 'lane5', mint: MINT, pnlPercent: -100 });
    if (block === 'post-rug') f.runner.guardStore.state.pendingPostRug = { mint: 'OTHER_RUG', exitTime: Date.now() };
    const before = structuredClone(f.runner.guardStore.state);
    const count = f.runner.reentryHistory.get(MINT).count;
    await f.trigger(block === 'gain' ? 14.99 : 20);
    assert.ok(Date.now() < parent.entryTime + 90_000);
    assert.equal(f.runner.lanes.lane5.openPosition, null);
    assert.equal(f.runner.reentryHistory.get(MINT).count, count);
    assert.deepEqual(f.runner.guardStore.state, before);
    assert.equal(f.audit().filter(row => /^REENTRY_/.test(row.entryClass || '') && row.phase === 'QUOTE_REQUESTED').length, 0);
  });
}

for (const mutation of ['pause', 'open', 'detached', 'LP', 'rotation', 'cap', 'security']) {
  test(`reentry cancels for ${mutation} during quote, without buying or consuming a guard`, async t => {
    const f = fixture(t, { guards: true });
    await f.enter(); await f.close();
    const state = structuredClone(f.runner.guardStore.state);
    if (mutation === 'security') {
      f.runner.checkTokenSecurityOnce = async () => ({ safe: false, reason: 'TEST_SECURITY' });
    } else {
      f.market.hook = result => {
        if (mutation === 'pause') f.runner.adaptivePolicy.pauseEntries = true;
        if (mutation === 'open') f.runner.lanes.lane4.openPosition = { mint: MINT };
        if (mutation === 'detached') f.runner.detachedPositions.push({ mint: MINT });
        if (mutation === 'LP') f.watch().lpRemovalObserved = true;
        if (mutation === 'rotation') f.runner.finalizeShadowRejectedWatch(MINT, 'DEV_NEW_TOKEN');
        if (mutation === 'cap') f.runner.adaptivePolicy.maxPoolAgeSeconds = 1;
        return result;
      };
    }
    await f.trigger();
    assert.equal(f.runner.lanes.lane5.openPosition, null);
    assert.equal(f.runner.reentryHistory.get(MINT).count, 0);
    assert.deepEqual(f.runner.guardStore.state, state);
    assert.ok(f.audit().some(row => row.entryClass === 'REENTRY_1' && row.phase === 'CANCELLED'));
  });
}

test('fresh BUY below the threshold cancels a WS trigger', async t => {
  const f = fixture(t);
  await f.enter(); await f.close();
  f.market.hook = result => ({ ...result, impliedPriceUsd: 0.12 });
  await f.trigger();
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  assert.equal(f.audit().at(-1).reason, 'REENTRY_GAIN_NOT_REACHED');
});

test('reentry uses active exit policy and multiplies normal stake, band factor and reentry factor', async t => {
  const f = fixture(t, { band: true, config: { ...REENTRY_DEFAULTS, stakeFactor: 0.8 } });
  await f.enter(); await f.close();
  writeFileSync(join(f.dataDir, 'flash-adaptive-policy.json'), JSON.stringify({
    tpPercent: 175, stopLossPercent: -22, hardTimeoutSeconds: 500, trailingTriggerPercent: 80, trailingDistancePercent: 20,
  }));
  f.runner.loadAdaptivePolicy(false);
  f.runner.settings.stakeUsd = 10;
  // Exercise the real security recheck for a band token after its original tracker was discarded.
  delete f.runner.checkTokenSecurityOnce;
  const evaluate = f.page.evaluate;
  f.page.evaluate = (cb, input) => input?.m ? { dev: {}, holders: [], bundler: { bundler_count: 4 },
    stat: { creator_hold_rate: 61.4, creator_created_count: 2 } } : evaluate(cb, input);
  await f.trigger();
  const pos = f.runner.lanes.lane5.openPosition;
  assert.equal(pos.entryClass, 'REENTRY_1');
  assert.equal(pos.devHoldingBand.entryClass, 'DEV_HOLDING_BAND');
  assert.equal(pos.behaviorState.selectedClass, 'DEV_HOLDING_BAND');
  assert.equal(pos.stakeUsd, 10 * 0.5 * 0.8);
  assert.equal(pos.behaviorState.effectiveParams.tpPercent, 175);
  assert.equal(pos.behaviorState.effectiveParams.stopLossPercent, -22);
  assert.equal(pos.behaviorState.effectiveParams.trailingTriggerPercent, 80);
  assert.equal(positionHoldSeconds(500, pos), 60);
  const trade = await f.close();
  assert.equal(trade.entryClass, 'REENTRY_1');
  assert.equal(trade.devHoldingBand.entryClass, 'DEV_HOLDING_BAND');
});

test('shadow candidate survives restart and can enter with no original WS tracker', async t => {
  const f = fixture(t);
  await f.enter(); await f.close();
  f.runner.persistShadowState(true);
  for (const w of f.runner.shadowRejectedWatches.values()) clearInterval(w.ammPoller);
  const restarted = new FlashSyndicateRunner({ dataDir: f.dataDir, dryRun: true });
  for (const key of ['page', 'logActivity', 'startPositionMonitoring', 'startPriceSnapshotPoller', 'ensureTokenSubscribed', 'checkTokenSecurityOnce']) {
    restarted[key] = f.runner[key];
  }
  restarted.settings.enabled = true;
  restarted.isRunning = true;
  restarted.restoreShadowWatches();
  await flush();
  const w = restarted.shadowRejectedWatches.get(MINT);
  assert.ok(w.reentry);
  f.market.price = w.reentry.exitPriceUsd * 1.2;
  const task = restarted.maybeReenterFromShadow(w, f.market.price);
  await f.tick(10_000); await task;
  assert.equal(restarted.lanes.lane5.openPosition.entryClass, 'REENTRY_1');
  for (const watch of restarted.shadowRejectedWatches.values()) clearInterval(watch.ammPoller);
});

test('paper-only origin cannot submit real orders on reentry, even with ALL_REAL enabled later', async t => {
  const f = fixture(t);
  await f.enter(false); await f.close();
  f.runner.settings.dryRun = false;
  f.runner.settings.activeRealLane = 'ALL_REAL';
  f.runner.liveAdapter.submitSwapOrder = async () => assert.fail('paper-only reentry submitted real BUY');
  await f.trigger();
  assert.equal(f.runner.lanes.lane5.openPosition.entryClass, 'REENTRY_1');
  assert.equal(f.runner.lanes.lane5.openPosition.allowRealOrder, false);
});

test('pause and another open lane block the trigger; the candidate remains until both clear', async t => {
  const f = fixture(t);
  await f.enter(); await f.close();
  f.runner.adaptivePolicy.pauseEntries = true;
  await f.trigger();
  assert.equal(f.runner.pendingAdaptiveEntries.size, 0);
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  f.runner.adaptivePolicy.pauseEntries = false;
  f.runner.lanes.lane4.openPosition = { mint: MINT };
  await f.trigger();
  assert.equal(f.runner.pendingAdaptiveEntries.size, 0);
  f.runner.lanes.lane4.openPosition = null;
  await f.trigger();
  assert.equal(f.runner.lanes.lane5.openPosition.entryClass, 'REENTRY_1');
});

test('two no-liquidity AMM polls end shadow and cancel any continuation', async t => {
  const f = fixture(t);
  await f.enter(); await f.close();
  f.market.hook = () => ({ ok: false, error: 'no route' });
  await f.tick(10_000);
  assert.equal(f.watch().ammNoRouteCount, 1);
  await f.trigger();
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  assert.equal(f.watch(), undefined);
  const record = JSON.parse(readFileSync(join(f.dataDir, 'rejected-watches.jsonl'), 'utf8').trim());
  assert.equal(record.endReason, 'AMM_NO_ROUTE_2X');
});

test('a rug on a different mint does not activate D1 or skip the next normal entry', async t => {
  const f = fixture(t);
  f.runner.behaviorHistory.observe({ laneId: 'lane5', mint: 'PREV_RUG', symbol: 'TEST',
    entryTime: START - 20_000, exitTime: START - 10_000, pnlPercent: -100 });
  f.runner.reentryHistory.observe({ laneId: 'lane5', mint: 'PREV_RUG', pnlPercent: -100 });
  await f.enter();
  assert.equal(f.runner.lanes.lane5.openPosition.behaviorState.prevSeriesOutcome, 'RUG_CEPAT');
  await f.close(); await f.trigger();
  assert.equal(f.runner.lanes.lane5.openPosition.entryClass, 'REENTRY_1');
});

test('a recent pending post-rug window delays reentry and its 60s hold starts at actual entry', async t => {
  const f = fixture(t, { guards: true });
  await f.enter();
  await f.tick(90_000); // Finish the parent's first-symbol guard.
  await f.close();
  f.runner.guardStore.state.pendingPostRug = { mint: 'OTHER_RUG', exitTime: Date.now() };
  await f.trigger();
  assert.equal(f.runner.lanes.lane5.openPosition, null);
  await f.tick(50_000);
  await f.trigger();
  const pos = f.runner.lanes.lane5.openPosition;
  assert.equal(pos.entryClass, 'REENTRY_1');
  assert.equal(pos.adaptiveGuard.postRug, true);
  assert.equal(pos.adaptiveGuard.assignedAtMs, pos.entryTime);
  assert.equal(positionHoldSeconds(500, pos), 60);
});

const FACTORY_CREATOR = 'B78Yg9HB2aZSBPjSc77VQGzzPeBCnxwPq6SBZT9FxkYt';
const FACTORY_CONFIG = { enabled: true, wallets: [FACTORY_CREATOR], freshPoolAgeCapSeconds: 60,
  freshMaxEntryPoolAgeSeconds: 60, reentryPoolAgeCapSeconds: 150, starterSkipEnabled: true, starterSkipMaxPoolAgeSeconds: 60 };
async function factoryReentryFixture(t, { band = false, detached = false, reentryAge = 110 } = {}) {
  const f = fixture(t, { config: poolAgeReentryConfig, band });
  const file = join(f.dataDir, 'adaptive-behavior-config.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), factoryGuard: FACTORY_CONFIG }));
  writeFileSync(join(f.dataDir, 'flash-adaptive-policy.json'), JSON.stringify({ maxPoolAgeSeconds: 100, hardTimeoutSeconds: 240 }));
  f.runner.loadAdaptivePolicy(false);
  f.tracker.creatorId = FACTORY_CREATOR;
  f.runner.factoryVenueResolver.readOwner = async () => 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
  await f.enter();
  assert.equal(f.runner.lanes.lane5.openPosition.behaviorState.factoryExitCapSeconds, 60);
  await f.close();
  await f.tick(reentryAge * 1000 - 10_000 - (Date.now() - f.watch().poolCreatedAtMs));
  await f.trigger();
  const pos = f.runner.lanes.lane5.openPosition;
  if (pos) {
    delete pos.simRawBaseUnits;
    f.runner.quoteExitRoute = async () => ({ ok: true, impliedPriceUsd: pos.entryPriceUsd,
      quote: { outAmount: String(Math.round(pos.stakeSol * 1e9)) } });
    if (detached) { f.runner.lanes.lane5.openPosition = null; f.runner.detachedPositions.push(pos); }
  }
  return { ...f, pos };
}

for (const detached of [false, true]) {
  for (const band of [false, true]) {
    test(`factory reentry (${detached ? 'detached' : 'active'}, BAND=${band}) survives policy 100 and exits at 150`, async t => {
      const f = await factoryReentryFixture(t, { band, detached });
      const pos = f.pos;
      assert.ok(pos);
      assert.equal(pos.behaviorState.creatorId, FACTORY_CREATOR);
      assert.equal(pos.entryClass, 'REENTRY_1');
      assert.equal(pos.behaviorState.factoryPool, true);
      assert.equal(pos.behaviorState.factoryExitCapSeconds, 150);
      assert.equal(pos.behaviorState.reentryPoolAgeCapSeconds, 300);
      assert.equal(f.runner.positionPoolAgeExitCapSeconds(pos, 100), 150);
      assert.equal(Boolean(pos.devHoldingBand), band);
      assert.equal(f.runner.evaluatePositionExitTick(pos, pos.entryPriceUsd, pos.poolCreatedAtMs + 149_999, detached), null);
      assert.equal(f.runner.evaluatePositionExitTick(pos, pos.entryPriceUsd, pos.poolCreatedAtMs + 150_000, detached), 'POOL_AGE_CAP_150S');
      FlashSyndicateRunner.prototype.startPositionMonitoring.call(f.runner);
      await f.tick(40_000);
      assert.equal(detached ? f.runner.detachedPositions.includes(pos) : f.runner.lanes.lane5.openPosition === pos, false);
      const trade = f.runner.lanes.lane5.closedTrades[0];
      assert.equal(trade.exitReason, 'POOL_AGE_CAP_150S');
      assert.equal(trade.behaviorState.factoryPool, true);
      const saved = readFileSync(join(f.dataDir, 'trades.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).at(-1);
      assert.equal(saved.behaviorState.factoryExitCapSeconds, 150);
    });
  }
}

test('factory reentry crossing 150 during its wait is cancelled without consuming another entry', async t => {
  const f = await factoryReentryFixture(t, { reentryAge: 150 });
  assert.equal(f.pos, null);
  assert.equal(f.audit().at(-1).reason, 'ADAPTIVE_POOL_AGE_CAP');
  assert.equal(f.runner.reentryHistory.get(MINT).count, 0);
});

test('factory config is loaded again for reentry; disabling it restores the 300s allowance', async t => {
  const f = await factoryReentryFixture(t);
  await f.close();
  const file = join(f.dataDir, 'adaptive-behavior-config.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  config.factoryGuard.enabled = false;
  writeFileSync(file, JSON.stringify(config));
  await f.tick(50_000);
  await f.trigger();
  const pos = f.runner.lanes.lane5.openPosition;
  assert.equal(pos.entryClass, 'REENTRY_2');
  assert.equal(pos.behaviorState.factoryPool, undefined);
  assert.equal(f.runner.positionPoolAgeExitCapSeconds(pos, 100), 300);
});

test('factory cap also prevents dump recovery from winning an exit after the pool-age deadline', async t => {
  const f = await factoryReentryFixture(t);
  const pos = f.pos;
  pos.adaptiveDumpRecovery = { targetPriceUsd: pos.entryPriceUsd };
  const quote = { ok: true, impliedPriceUsd: pos.entryPriceUsd, quote: { outAmount: '1000' } };
  await f.tick(40_000);
  const exits = [];
  f.runner.closeLanePosition = (...args) => { exits.push(args); };
  await f.runner.checkDumpRecoveryExit(pos, pos, quote);
  assert.deepEqual(exits, []);
  assert.equal(f.runner.lanes.lane5.openPosition, pos);
});
