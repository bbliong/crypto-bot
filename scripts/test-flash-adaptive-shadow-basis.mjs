import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFullTradeTimeline, simulatePolicyOnTrades } from './flash-adaptive-simulation.mjs';

test('shadow gains are normalized to the original entry instead of the shadow baseline', () => {
  const trade = { mint: 'token', entryTime: 100000, exitTime: 110000, elapsedSeconds: 10,
    entryPriceUsd: 100, pnlPercent: -20, exitReason: 'STOP_LOSS', priceSnapshots: [] };
  const shadow = { mint: 'token', rejectReason: 'POST_EXIT_SHADOW', poolCreatedAtMs: 90000,
    rejectedAtMs: 110000, firstAmmPriceUsd: 80,
    ammSnapshots: [{ sec: 30, priceUsd: 120, pnlPct: 50 }, { sec: 40, pnlPct: 25 }] };
  assert.deepEqual(buildFullTradeTimeline(trade, [shadow]).snaps.slice(1),
    [{ sec: 20, pnlPct: 20 }, { sec: 30, pnlPct: 0 }]);
  delete shadow.firstAmmPriceUsd;
  assert.equal(buildFullTradeTimeline(trade, [shadow]).snaps.length, 2);
});

test('a position still held at its recorded dump recovery exit receives the observed sell quote', () => {
  const trade = { mint: 'token', entryTime: 1000, elapsedSeconds: 32, exitPriceUsd: 114, pnlPercent: 14,
    exitReason: 'DUMP_RECOVERY_70', priceSnapshots: [{ sec: 10, pnlPct: -16 }, { sec: 32, pnlPct: 12 }] };
  const item = { trade, ...buildFullTradeTimeline(trade, []) };
  const cfg = { maxHold: 60, tp: 60, sl: -20 };
  assert.equal(simulatePolicyOnTrades([item], cfg).sumPct, 14);
  assert.equal(simulatePolicyOnTrades([item], { ...cfg, sl: -15 }).sumPct, -16);
  assert.equal(simulatePolicyOnTrades([item], { ...cfg, maxHold: 20 }).unsupported, 1);
});
