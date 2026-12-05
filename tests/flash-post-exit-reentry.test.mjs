import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REENTRY_DEFAULTS, readReentryConfig, ReentryHistory, createReentryCandidate, reentryBlockReason } from '../scripts/flash-post-exit-reentry.mjs';

const trade = { laneId: 'lane5', mint: 'MINT', entryTime: 1000, exitTime: 11_000,
  exitPriceUsd: 10, pnlPercent: 20, exitReason: 'DUMP_RECOVERY_70' };
function fixture(overrides = {}, position = trade) {
  const closed = { ...trade, ...overrides };
  const history = new ReentryHistory();
  history.observe(closed);
  const candidate = createReentryCandidate(closed, position, REENTRY_DEFAULTS, history);
  const input = { candidate, state: history.get('MINT'), nowMs: 12_000, priceUsd: 11.5, watch: {} };
  return { history, candidate, input };
}

test('config reloads each time; missing/disabled/invalid preserve old behavior', t => {
  const dir = mkdtempSync(join(tmpdir(), 'reentry-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(readReentryConfig(dir), null);
  const put = value => writeFileSync(join(dir, 'adaptive-behavior-config.json'), JSON.stringify(value));
  for (const raw of [undefined, null, [], { enabled: false }, { maxPerMint: 1.5 }, { maxPerMint: 11 },
    { minPostExitGainPct: 0 }, { windowSeconds: 1801 }, { stakeFactor: -1 }, { stakeFactor: '1' },
    ...[0, -1, '300', false, {}, []].map(maxPoolAgeSeconds => ({ maxPoolAgeSeconds }))]) {
    put({ reentry: raw }); assert.equal(readReentryConfig(dir), null);
  }
  put({ reentry: {} }); assert.deepEqual(readReentryConfig(dir), REENTRY_DEFAULTS);
  put({ reentry: { stakeFactor: 0.7 } }); assert.equal(readReentryConfig(dir).stakeFactor, 0.7);
  put({ reentry: { maxPoolAgeSeconds: 300, windowSeconds: 300 } });
  assert.deepEqual(readReentryConfig(dir), { ...REENTRY_DEFAULTS, maxPoolAgeSeconds: 300, windowSeconds: 300 });
  put({ reentry: { maxPoolAgeSeconds: null } });
  assert.deepEqual(readReentryConfig(dir), { ...REENTRY_DEFAULTS, maxPoolAgeSeconds: null });
  writeFileSync(join(dir, 'adaptive-behavior-config.json'), '{"reentry":{"maxPoolAgeSeconds":1e999}}');
  assert.equal(readReentryConfig(dir), null);
});

test('trigger is relative to actual exit price, inside the exit window', () => {
  const { input } = fixture();
  assert.equal(reentryBlockReason(input), undefined);
  assert.equal(reentryBlockReason({ ...input, priceUsd: 11.49 }), 'REENTRY_GAIN_NOT_REACHED');
  assert.equal(reentryBlockReason({ ...input, nowMs: 191_001 }), 'REENTRY_WINDOW_EXPIRED');
  assert.equal(reentryBlockReason({ ...input, nowMs: 191_000 }), undefined);
});

test('rug/LP/no route forbid entry forever, including after a later profitable record', () => {
  for (const override of [{ pnlPercent: -50 }, { pnlPercent: -100 },
    ...['RUGPULL_EMERGENCY_LP_REMOVE', 'LP_REMOVE', 'NO_ROUTE', 'EMERGENCY_LP_REMOVE', 'DEV_EARLY_REMOVE'].map(exitReason => ({ exitReason }))]) {
    const { candidate, history } = fixture(override);
    assert.equal(candidate, null);
    history.observe({ ...trade, exitTime: 22_000 });
    assert.equal(createReentryCandidate(trade, trade, REENTRY_DEFAULTS, history), null);
  }
  assert.ok(fixture({ pnlPercent: -49 }).candidate);
});

test('max two, green continues; a losing reentry does not extend and a rug stops the chain', () => {
  const { history } = fixture();
  const first = { ...trade, entryClass: 'REENTRY_1', exitTime: 20_000 };
  history.observe(first); history.observe(first);
  assert.equal(createReentryCandidate(first, first, REENTRY_DEFAULTS, history).number, 2);
  assert.equal(createReentryCandidate({ ...first, pnlPercent: -1 }, first, REENTRY_DEFAULTS, history), null);
  history.observe({ ...first, entryClass: 'REENTRY_2' });
  assert.equal(createReentryCandidate(first, first, REENTRY_DEFAULTS, history), null);
  const rugHistory = fixture().history;
  rugHistory.observe({ ...first, pnlPercent: -100 });
  assert.equal(createReentryCandidate(first, first, REENTRY_DEFAULTS, rugHistory), null);
});

test('first-symbol window never vetoes reentry, including a position-one parent', () => {
  const { input, candidate } = fixture({}, { ...trade, behaviorState: { seriesPos: 1 },
    adaptiveGuard: { enabled: true, firstSymbol: true, capSeconds: 90 } });
  assert.equal(candidate.guardUntilMs, 0);
  assert.equal(reentryBlockReason(input), undefined);
});

test('parent post-rug, pending post-rug, pause and open positions veto triggers without consuming entries', () => {
  const { input, history } = fixture({}, { ...trade,
    adaptiveGuard: { enabled: true, firstSymbol: true, postRug: true, capSeconds: 60 } });
  assert.equal(reentryBlockReason(input), 'REENTRY_GUARD_ACTIVE');
  assert.equal(reentryBlockReason({ ...input, nowMs: 60_999 }), 'REENTRY_GUARD_ACTIVE');
  assert.equal(reentryBlockReason({ ...input, nowMs: 61_000 }), undefined);
  assert.equal(reentryBlockReason({ ...input, nowMs: 61_000, postRugUntilMs: 100_000 }), 'REENTRY_GUARD_ACTIVE');
  assert.equal(reentryBlockReason({ ...input, pauseEntries: true }), 'REENTRY_PAUSED');
  assert.equal(reentryBlockReason({ ...input, hasOpenPosition: true }), 'REENTRY_MINT_BUSY');
  for (const watch of [{ removed: true }, { lpRemovalObserved: true }, { ammNoRouteCount: 1 }]) {
    assert.equal(reentryBlockReason({ ...input, watch }), 'REENTRY_POOL_UNAVAILABLE');
  }
  assert.equal(history.get('MINT').count, 0);
});

test('persisted open reentry consumes its ordinal; stale shadow cannot replay on restart', () => {
  const { history, input } = fixture();
  history.observe({ laneId: 'lane5', mint: 'MINT', entryClass: 'REENTRY_1' });
  assert.equal(reentryBlockReason({ ...input, state: history.get('MINT') }), 'REENTRY_LIMIT');
  history.observe({ ...trade, exitTime: 25_000 });
  assert.equal(reentryBlockReason({ ...input, state: history.get('MINT') }), 'REENTRY_CHAIN_STOPPED');
});
