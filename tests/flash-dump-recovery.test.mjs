import assert from 'node:assert/strict';
import test from 'node:test';
import { dumpRecoveryForEntry } from '../scripts/flash-dump-recovery.mjs';

const quoteAtMs = 100_000;
const candle = (closedAtMs, close, supplyBasis = 1_000_000_000) => ({
  time: closedAtMs - 1000,
  close,
  amount: 100,
  volume: (100 * close) / supplyBasis,
});

test('uses the historical supply basis and takes 70% of the entry-to-peak gap', () => {
  for (const supply of [1_000_000_000, 800_000]) {
    const recovery = dumpRecoveryForEntry([
      candle(93_000, 96_000, supply),
      candle(97_000, 54_000, supply),
      candle(101_000, 20_000, supply),
    ], quoteAtMs, 54_000 / supply);
    assert.ok(Math.abs(recovery.targetPriceUsd * supply - 83_400) < 1e-8);
    assert.equal(recovery.lowAtMs, 97_000);
    assert.equal(recovery.dropPercent, 43.75);
  }
});

test('ignores an old peak, stale quotes, and drops of exactly 20%', () => {
  assert.equal(dumpRecoveryForEntry([
    candle(39_999, 400),
    candle(90_000, 100),
    candle(99_000, 80),
  ], quoteAtMs, 80e-9), null);
  assert.equal(dumpRecoveryForEntry([
    candle(80_000, 100), candle(89_999, 50),
  ], quoteAtMs, 50e-9), null);
});

test('does not set a target once the pre-dump price is recovered', () => {
  const history = [candle(92_000, 100), candle(94_000, 50), candle(99_000, 80)];
  assert.equal(dumpRecoveryForEntry(history, quoteAtMs, 110e-9), null);
  assert.equal(dumpRecoveryForEntry([
    ...history, candle(99_500, 101),
  ], quoteAtMs, 80e-9), null);
});
