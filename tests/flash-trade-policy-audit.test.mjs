import test from 'node:test';
import assert from 'node:assert/strict';
import { captureTradePolicy, observeTradePolicy, buildTradePolicyAudit } from '../scripts/flash-trade-policy-audit.mjs';

const initial = { regime: 'A', updatedAtMs: 10, tpPercent: 100, stopLossPercent: -25 };
const trade = { laneId: 'lane5', entryTime: 20, exitTime: 50 };

test('historical audit excludes future policies and includes rules that changed while open', () => {
  const audit = buildTradePolicyAudit(trade, [
    { ...initial, updatedAtMs: 60, tpPercent: 900 },
    initial, { ...initial, updatedAtMs: 30, tpPercent: 150 },
    { ...initial, updatedAtMs: 40, tpPercent: 150 },
  ]);
  assert.equal(audit.entry.policy.tpPercent, 100);
  assert.equal(audit.exit.policy.tpPercent, 150);
  assert.equal(audit.changes.length, 1);
  assert.equal(audit.changes[0].policy.capturedAtMs, 30);
  assert.equal(audit.exit.source, 'reconstructed');
});

test('missing old policy stays unavailable instead of borrowing future or current rules', () => {
  const audit = buildTradePolicyAudit(trade, [{ ...initial, updatedAtMs: 60 }]);
  assert.equal(audit.entry.policy, null);
  assert.equal(audit.exit.policy, null);
  assert.deepEqual(audit.changes, []);
  assert.equal(buildTradePolicyAudit({ ...trade, laneId: 'lane1' }, [initial]), null);
});

test('worker snapshots survive policy mutation and repeated writes do not create false changes', () => {
  const policy = { ...initial };
  const entry = captureTradePolicy(policy, 20);
  const position = { adaptivePolicyEntry: entry, adaptivePolicyTimeline: [entry] };
  observeTradePolicy(position, { ...policy, updatedAtMs: 25 }, 26);
  assert.equal(position.adaptivePolicyTimeline.length, 1);
  policy.tpPercent = 180;
  observeTradePolicy(position, policy, 32);
  assert.equal(entry.tpPercent, 100);
  assert.equal(position.adaptivePolicyTimeline.length, 2);
  const saved = { ...trade, ...position, adaptivePolicyExit: captureTradePolicy(policy, 50) };
  policy.tpPercent = 999;
  const audit = buildTradePolicyAudit(saved, [{ ...initial, tpPercent: 888 }]);
  assert.equal(audit.entry.source, 'recorded');
  assert.equal(audit.entry.policy.tpPercent, 100);
  assert.equal(audit.exit.policy.tpPercent, 180);
  assert.equal(audit.changes.length, 1);
  assert.equal(audit.changes[0].source, 'recorded');
});

test('legacy open positions can record later observations without claiming an entry snapshot', () => {
  const position = {};
  observeTradePolicy(position, { ...initial, tpPercent: 140 }, 35);
  const audit = buildTradePolicyAudit({ ...trade, ...position, adaptivePolicyExit: captureTradePolicy(initial, 50) }, []);
  assert.equal(audit.entry.source, 'unavailable');
  assert.equal(audit.exit.source, 'recorded');
  assert.equal(audit.changes[0].policy.tpPercent, 140);
});
