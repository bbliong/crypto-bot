import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BehaviorHistory, classifyOutcome, updateShape, seriesStakeFactor } from './flash-adaptive-behavior.mjs';

const now = Date.parse('2026-12-05T00:15:00+07:00');
const day = 86_400_000;

test('series stake reloads config and only scales a known first fresh position', t => {
  const dir = mkdtempSync(join(tmpdir(), 'series-stake-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = config => writeFileSync(join(dir, 'adaptive-behavior-config.json'), JSON.stringify(config));
  assert.equal(seriesStakeFactor(dir, 1), 1);
  for (const config of [{}, { seriesStake: null }, { seriesStake: { enabled: false, firstPositionFactor: 0.5 } }]) {
    put(config);
    assert.equal(seriesStakeFactor(dir, 1), 1);
  }
  put({ seriesStake: { enabled: true, firstPositionFactor: 0.5 } });
  assert.equal(seriesStakeFactor(dir, 1), 0.5);
  for (const pos of [2, 3, 100, null, undefined, '1', 0]) assert.equal(seriesStakeFactor(dir, pos), 1);
  assert.equal(seriesStakeFactor(dir, 1, true), 1);
  put({ seriesStake: { enabled: true, firstPositionFactor: 0.3 } });
  assert.equal(seriesStakeFactor(dir, 1), 0.3);
  put({ seriesStake: { enabled: true } });
  assert.equal(seriesStakeFactor(dir, 1), 0.5);
  for (const factor of [0, -0.5, 1.5, '0.5']) {
    put({ seriesStake: { enabled: true, firstPositionFactor: factor } });
    assert.equal(seriesStakeFactor(dir, 1), 1);
  }
  writeFileSync(join(dir, 'adaptive-behavior-config.json'), '{');
  assert.equal(seriesStakeFactor(dir, 1), 1);
});

function trade(mint, offset, pnlPercent, creatorId = 'A') {
  const entryTime = now + offset;
  return { laneId: 'lane5', mint, symbol: 'ABC', entryTime, exitTime: entryTime + 20_000,
    pnlPercent, behaviorState: { creatorId } };
}
test('intraday finishes, unique mints, regime and series use the information available at entry', () => {
  const h = new BehaviorHistory();
  const old = trade('old', -day, -100, 'B');
  const fast = trade('fast', -300_000, -100);
  const good = trade('good', -100_000, 15);
  for (const t of [good, old, fast, fast, { ...fast, laneId: 'lane1', mint: 'other' },
    trade('open', -2_000, -100), trade('future', 200_000, -100)]) h.observe(t);
  const s = h.snapshot('next', ' AbC ', now, { creatorId: 'A' });
  assert.deepEqual(s.creatorStatsIntraday, { n: 2, nRug: 1, nRugCepat: 1, rugRate: 0.5, lastOutcome: 'HIDUP' });
  assert.equal(s.regimeFlag, 'CHANGED');
  assert.equal(s.seriesPos, 5);
  assert.equal(s.prevSeriesOutcome, null);
  assert.equal(s.prevSeriesPnl, null);
  assert.deepEqual(h.series('other', 'abc', now - 50_000),
    { seriesKey: 'abc', seriesPos: 4, prevSeriesOutcome: 'HIDUP', prevSeriesPnl: 15 });
  assert.equal(h.series('x', 'SYNDICATE', now).seriesPos, null);
  assert.equal(h.snapshot('x', 'x', now, { creatorId: null }).creatorStatsIntraday.rugRate, null);
  const tomorrow = h.snapshot('x', 'x', now + day, { creatorId: 'A' });
  assert.equal(tomorrow.regimeFlag, 'SAME');
  assert.equal(tomorrow.creatorStatsIntraday.n, 0);
});
test('rug boundary and prefix labels use only observations up to each checkpoint', () => {
  const t = trade('fast', 0, -100);
  assert.equal(classifyOutcome({ ...t, poolCreatedAtMs: t.exitTime - 99_999 }), 'RUG_CEPAT');
  assert.equal(classifyOutcome({ ...t, poolCreatedAtMs: t.exitTime - 100_000 }), 'RUG_LAMBAT');
  const pos = { entryTime: now, entryPriceUsd: 1, shapeSoFar: { 10: null, 30: null, 60: null },
    priceSnapshots: [[2, 1], [7, 1.01], [11, 1.22], [15, 1.11]].map(([sec, priceUsd]) =>
      ({ sec: sec + 10, observedAtMs: now + sec * 1000, priceUsd, pnlPct: 999, source: 'AMM' })) };
  updateShape(pos, now + 8000);
  assert.equal(pos.shapeSoFar[10], null);
  updateShape(pos, now + 32000);
  assert.deepEqual(pos.shapeSoFar, { 10: 'DATAR', 30: 'BUKIT', 60: null });
});
