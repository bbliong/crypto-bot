import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closes, firstDipBounce, replayBounce } from './research-first-dip-bounce.mjs';

const points = values => values.map(([second, price]) => ({ time: second * 1000, price }));
test('initial launch candle open and intrabar extremes do not invent a tradable bottom', () => {
  const p = closes([{ time: 1000, open: '.001', low: '.001', high: 100, close: 100 },
    { time: 2000, low: 50, high: 120, close: 99 }]);
  assert.equal(p[0].time, 2000);
  assert.equal(firstDipBounce(p).status, 'NO_EARLY_DROP');
});
test('bounce uses only a previously observed running low, independent of later peaks', () => {
  const prefix = points([[1, 100], [3, 80], [5, 70], [7, 74]]);
  const a = firstDipBounce(prefix), b = firstDipBounce([...prefix, ...points([[9, 500], [10, 1]])]);
  assert.equal(a.low.price, 70); assert.equal(a.bounce.time, 7000);
  assert.deepEqual(a, b);
});
test('residual prints after a 95% collapse are not a new valid bounce', () => {
  const p = firstDipBounce(points([[1, 100], [3, 1], [4, 2]]));
  assert.equal(p.status, 'COLLAPSE_BEFORE_BOUNCE');
});
test('buy waits for confirmation plus latency and never fills at the earlier low', () => {
  const ps = points([[1, 100], [3, 70], [5, 74], [7, 80], [10, 90], [12, 92]]);
  const r = replayBounce(ps, firstDipBounce(ps));
  assert.equal(r.status, 'SIMULATED');
  assert.equal(r.buyTime, 7000); assert.equal(r.buyBasePct, 80);
  assert.equal(r.sellTime, 12000);
});
test('a sell triggered before the base can lose when price collapses during execution latency', () => {
  const ps = points([[1, 100], [3, 70], [5, 74], [7, 80], [10, 90], [12, 10]]);
  const r = replayBounce(ps, firstDipBounce(ps));
  assert.equal(r.reason, 'TARGET'); assert.ok(r.netUsd < 0);
});
test('sparse buys remain unknown; extra waiting can miss the available entry', () => {
  const ps = points([[1, 100], [3, 70], [5, 74], [7, 80], [10, 90], [17, 99]]);
  const p = firstDipBounce(ps);
  assert.equal(replayBounce(ps, p, { waitSeconds: 10 }).status, 'SKIP_RECOVERED_DURING_WAIT');
  assert.equal(replayBounce(points([[1, 100], [3, 70], [5, 74], [30, 80]]), p).status, 'UNKNOWN_BUY_QUOTE');
});
