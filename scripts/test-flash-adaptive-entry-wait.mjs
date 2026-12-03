import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADAPTIVE_ENTRY_WAIT_MS, runAdaptiveEntryWait, adaptiveEntryBlockReason } from './flash-adaptive-entry-wait.mjs';

function scenario(overrides = {}) {
  let clock = 100_000;
  const events = [], calls = [];
  const audit = { mint: 'TEST', rulesPassedAtMs: clock, delayMs: ADAPTIVE_ENTRY_WAIT_MS };
  const options = { audit, now: () => clock, sleep: async ms => { clock += ms; },
    check: () => undefined, revalidate: async () => { calls.push('revalidate'); },
    enter: async audit => { calls.push('fresh quote'); clock += 321; audit.enteredAtMs = clock; return true; },
    record: event => events.push(event), ...overrides };
  return { audit, calls, events, run: () => runAdaptiveEntryWait(options), advance: ms => { clock += ms; } };
}

test('wait starts at the passed-rules signal; quote latency is recorded separately', async () => {
  const s = scenario();
  await s.run();
  assert.equal(s.audit.waitCompletedAtMs - s.audit.rulesPassedAtMs, 10_000);
  assert.equal(s.audit.enteredAtMs - s.audit.rulesPassedAtMs, 10_321);
  assert.deepEqual(s.calls, ['revalidate', 'fresh quote']);
  assert.equal(s.audit.phase, 'ENTERED');
  assert.equal(s.events[0].phase, 'WAITING');
});

test('metadata work after the signal counts toward the 10 seconds rather than resetting the clock', async () => {
  const s = scenario(); s.advance(2_000); await s.run();
  assert.equal(s.audit.waitStartedAtMs - s.audit.rulesPassedAtMs, 2_000);
  assert.equal(s.audit.waitCompletedAtMs - s.audit.rulesPassedAtMs, 10_000);
});

test('LP removal during the wait prevents revalidation and buy', async () => {
  // Inject a deterministic removal after two timer polls.
  let polls = 0;
  const s = scenario({ check: () => ++polls >= 3 ? 'POOL_REMOVED' : undefined });
  await s.run();
  assert.equal(s.audit.phase, 'CANCELLED');
  assert.equal(s.audit.reason, 'POOL_REMOVED');
  assert.deepEqual(s.calls, []);
});

test('policy or pool change while security request is in flight cancels entry', async () => {
  let blocked = false;
  const s = scenario({ check: () => blocked ? 'POLICY_NO_LONGER_ELIGIBLE' : undefined,
    revalidate: async () => { blocked = true; } });
  await s.run();
  assert.equal(s.audit.reason, 'POLICY_NO_LONGER_ELIGIBLE');
  assert.deepEqual(s.calls, []);
});

test('failed security, no route, and quote exceptions are audited without opening a position', async () => {
  for (const options of [
    { revalidate: async () => 'DEV_HOLDING_EXCESSIVE' },
    { enter: async () => false },
    { enter: async () => { throw new Error('QUOTE_TIMEOUT'); } },
  ]) {
    const s = scenario(options); await s.run();
    assert.equal(s.audit.phase, 'CANCELLED');
    assert.equal(s.audit.enteredAtMs, undefined);
    assert.ok(s.events.at(-1).reason);
  }
});

test('an existing shutdown cancellation remains terminal even after an async callback returns', async () => {
  const s = scenario({ revalidate: async () => { s.audit.phase = 'CANCELLED'; s.audit.reason = 'RUNNER_STOPPED'; return 'RUNNER_STOPPED'; } });
  await s.run();
  assert.equal(s.audit.phase, 'CANCELLED');
  assert.deepEqual(s.calls, []);
});

const valid = () => ({ running: true, enabled: true, eligible: true, browserReady: true,
  poolAgeSeconds: 20, gateSeconds: 120, maxPoolAgeSeconds: 640,
  tracker: { isPumpSwap: true, removed: false, initLpPct: 50, currentLpPct: 0, addBuySol: 25 } });
test('PumpSwap buy-driven reserve decline is allowed, actual LP removal is rejected', () => {
  assert.equal(adaptiveEntryBlockReason(valid()), undefined);
  const removed = valid(); removed.tracker.removed = true;
  assert.equal(adaptiveEntryBlockReason(removed), 'POOL_REMOVED_DURING_WAIT');
});
test('revalidation enforces current gates, cap, policy, browser and tracker availability', () => {
  for (const patch of [
    { running: false }, { enabled: false }, { eligible: false }, { browserReady: false },
    { tracker: undefined }, { poolAgeSeconds: 121 }, { maxPoolAgeSeconds: 20 },
  ]) assert.ok(adaptiveEntryBlockReason({ ...valid(), ...patch }));
});

test('age rejection records the applicable limit and the stage that failed', async () => {
  assert.equal(adaptiveEntryBlockReason({ ...valid(), poolAgeSeconds: 119, maxPoolAgeSeconds: 100 }), 'ADAPTIVE_POOL_AGE_CAP');
  assert.equal(adaptiveEntryBlockReason({ ...valid(), poolAgeSeconds: 121, maxPoolAgeSeconds: 130 }), 'WS_GATE_AGE_LIMIT');
  assert.equal(adaptiveEntryBlockReason({ ...valid(), poolAgeSeconds: 120, maxPoolAgeSeconds: 130 }), undefined);
  const early = scenario({ check: () => 'ADAPTIVE_POOL_AGE_CAP' });
  await early.run();
  assert.equal(early.audit.cancelledFromPhase, 'WAITING');
  assert.equal(early.audit.waitCompletedAtMs, undefined);
  const late = scenario({ revalidate: async () => 'ADAPTIVE_POOL_AGE_CAP' });
  await late.run();
  assert.equal(late.audit.cancelledFromPhase, 'RECHECKING');
  assert.equal(late.audit.waitCompletedAtMs - late.audit.rulesPassedAtMs, 10_000);
});
