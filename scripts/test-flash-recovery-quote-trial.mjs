import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SAME_NAME_EXIT_POLICY, RECOVERY_EXIT_POLICY, confirmedRecoverySellDecision,
  isNoLiquidity, observeRecovery, paperSellDecision, postExitRecoveryAnchor,
  priorSameNameRugs, quoteDecision, rateLimitKind, recoveryAnchor,
} from './flash-recovery-quote-trial.mjs';

const candle = (time, close) => ({ time: time - 1000, close, volume: close, amount: 1e9 });

test('uses closed candles and the latest unrecovered drawdown before the Adaptive quote', () => {
  const points = [candle(65_000, 100), candle(66_000, 60), candle(69_000, 70), candle(71_000, 400)];
  const anchor = recoveryAnchor(points, 70_000, 72_000);
  assert.equal(anchor.status, 'ELIGIBLE');
  assert.equal(anchor.supply, 1e9);
  assert.equal(anchor.peak.price, 100);
  assert.equal(anchor.low.price, 60);
  assert.equal(recoveryAnchor(points, 80_000, 80_000).status, 'DROP_NOT_OVER_25');
});

test('the rebound can trigger before reaching the old peak and subsequent corrections have a new level', () => {
  const peak = { time: 10_000, price: 100 };
  const low = { time: 11_000, price: 60 };
  const watch = { peak, low, last: low };
  assert.equal(observeRecovery(watch, { time: 12_000, price: 79 }, 12_500), null);
  const signal = observeRecovery(watch, { time: 13_000, price: 80 }, 13_500);
  assert.equal(signal.target, 80);
  assert.equal(observeRecovery(watch, { time: 13_000, price: 80 }, 14_000), null);
  assert.equal(observeRecovery(watch, { time: 14_000, price: 120 }, 14_000), null);
  assert.equal(observeRecovery(watch, { time: 15_000, price: 65 }, 15_000), null);
  assert.equal(observeRecovery(watch, { time: 16_000, price: 93 }, 16_000).target, 92.5);
});

test('both arms share recovery and quote timing; the capped arm requires a comparable fresh close', () => {
  const signal = { observedAt: 1000, target: 80 };
  const reference = { time: 2000, price: 100 };
  assert.equal(quoteDecision('BASELINE', 115, reference, signal, 3000, true), 'ACCEPT');
  assert.equal(quoteDecision('QUOTE_CAP_10', 110, reference, signal, 3000, true), 'ACCEPT');
  assert.equal(quoteDecision('QUOTE_CAP_10', 115, reference, signal, 3000, true), 'QUOTE_ABOVE_CAP');
  assert.equal(quoteDecision('QUOTE_CAP_10', 105, reference, signal, 3000, false), 'CHART_POOL_DIFFERS');
  assert.equal(quoteDecision('QUOTE_CAP_10', 105, reference, signal, 12_001, true), 'CANDLE_STALE');
  assert.equal(quoteDecision('BASELINE', 79, reference, signal, 3000, true), 'BELOW_RECOVERY_LEVEL');
  assert.equal(quoteDecision('BASELINE', 100, reference, signal, 21_001, true), 'QUOTE_WINDOW_EXPIRED');
});

test('exits use the quoted amount and the timer starts at each arm’s buy', () => {
  const position = { at: 2000, inLamports: '1000', stopLossPercent: -15 };
  assert.deepEqual(paperSellDecision(position, '1250', 3000), { reason: 'TAKE_PROFIT_25', pnlPercent: 25 });
  assert.equal(paperSellDecision(position, '800', 3000).reason, 'STOP_LOSS_ADAPTIVE');
  assert.equal(paperSellDecision(position, '1000', 601999).reason, null);
  assert.equal(paperSellDecision(position, '1000', 602000).reason, 'TIMEOUT_600S');
});

test('rate limits and network failures are not liquidity loss', () => {
  assert.equal(isNoLiquidity({ status: 429, error: 'no route' }), false);
  assert.equal(isNoLiquidity({ status: 408, error: 'BROWSER_EVAL_TIMEOUT' }), false);
  assert.equal(isNoLiquidity({ status: 200, ok: true, error: 'no route' }), false);
  assert.equal(isNoLiquidity({ status: 200, ok: false, error: 'no route' }), true);
  assert.equal(isNoLiquidity({ status: 200, apiCode: 429, ok: false, error: 'no route' }), false);
  assert.equal(rateLimitKind(null, 'CHART_HTTP_429'), 'HTTP_429');
  assert.equal(rateLimitKind(200, 'Try again later', 429), 'API_RATE_LIMIT');
});

test('post-exit trading needs a fresh correction even if a larger decline occurred before the original sale', () => {
  const points = [candle(65_000, 160), candle(66_000, 100), candle(69_000, 105), candle(71_000, 70)];
  const anchor = postExitRecoveryAnchor(points, 70_000, 72_000);
  assert.equal(anchor.peak.price, 105);
  assert.equal(anchor.low, null);
  assert.equal(observeRecovery(anchor, { time: 71_000, price: 70 }, 72_000), null);
  assert.equal(observeRecovery(anchor, { time: 72_000, price: 90 }, 72_500).target, 87.5);
});

test('an old rebound is consumed during catch-up and cannot trigger an entry with a later high', () => {
  const peak = { time: 10_000, price: 100 };
  const low = { time: 11_000, price: 60 };
  const watch = { peak, low, last: low };
  assert.equal(observeRecovery(watch, { time: 12_000, price: 80 }, 30_000), null);
  assert.equal(watch.low, null);
  assert.equal(observeRecovery(watch, { time: 29_000, price: 95 }, 30_000), null);
});

test('same-name rug requires a different mint and the prior trade to have closed before entry', () => {
  const old = { mint: 'old', tokenName: 'The  Quantum', entryTime: 10, exitTime: 20, exitReason: 'RUGPULL_EMERGENCY_LP_REMOVE' };
  const next = { mint: 'next', tokenName: '  THE QUANTUM ', entryTime: 23, exitTime: 26, exitReason: 'STOP_LOSS' };
  const afterNext = { ...next, mint: 'third', entryTime: 28, exitTime: 35 };
  const overlapping = { ...next, entryTime: 19 };
  assert.deepEqual(priorSameNameRugs([next, old]).get(next), { mint: 'old', exitAt: 20, reason: old.exitReason });
  assert.equal(priorSameNameRugs([afterNext, next, old]).has(afterNext), false);
  assert.equal(priorSameNameRugs([old, overlapping]).has(overlapping), false);
  const sameMint = { ...next, mint: old.mint };
  assert.equal(priorSameNameRugs([old, sameMint]).has(sameMint), false);
});

test('the same-name exit locks +20% only after an observed +25% and still targets +50%', () => {
  const pos = { at: 2000, inLamports: '1000', stopLossPercent: -15, ...SAME_NAME_EXIT_POLICY };
  assert.equal(paperSellDecision(pos, '1200', 3000).lockArmed, false);
  const first = paperSellDecision(pos, '1250', 4000);
  assert.equal(first.reason, null);
  assert.equal(first.lockArmed, true);
  const restored = JSON.parse(JSON.stringify({ ...pos, lockArmed: first.lockArmed }));
  assert.equal(paperSellDecision(restored, '1230', 5000).reason, null);
  assert.equal(paperSellDecision(restored, '1200', 6000).reason, 'PROFIT_LOCK_20');
  assert.equal(paperSellDecision(restored, '1500', 6000).reason, 'TAKE_PROFIT_50');
  assert.equal(paperSellDecision(restored, '800', 6000).reason, 'STOP_LOSS_ADAPTIVE');
  assert.equal(paperSellDecision(restored, '1230', 602000).reason, 'TIMEOUT_600S');
});

test('recovery stop confirmation survives a checkpoint and cancels when the sell quote recovers', () => {
  const position = { at: 1000, inLamports: '1000', stopLossPercent: -15, exitPolicy: RECOVERY_EXIT_POLICY };
  const first = confirmedRecoverySellDecision(position, '800', 2000);
  assert.equal(first.reason, null);
  assert.equal(first.nextSellAt, 4500);
  const restored = JSON.parse(JSON.stringify({ ...position, slConfirmation: first.slConfirmation }));
  assert.equal(confirmedRecoverySellDecision(restored, '800', 4499).reason, null);
  assert.equal(confirmedRecoverySellDecision(restored, '800', 4500).reason, 'STOP_LOSS_CONFIRMED');
  const recovered = confirmedRecoverySellDecision(restored, '900', 4500);
  assert.equal(recovered.reason, null);
  assert.equal(recovered.slPhase, 'SL_RECOVERED');
  assert.equal(recovered.slConfirmation, null);
  const later = confirmedRecoverySellDecision({ ...restored, slConfirmation: null }, '800', 6000);
  assert.equal(later.nextSellAt, 8500);
});

test('recovery hard stop, take profit and hold timeout preempt pending soft-stop confirmation', () => {
  const position = { at: 1000, inLamports: '1000', stopLossPercent: -15, exitPolicy: RECOVERY_EXIT_POLICY,
    slConfirmation: { at: 2000, pnlPercent: -20 } };
  assert.equal(confirmedRecoverySellDecision(position, '750', 2100).reason, 'STOP_LOSS_HARD_25');
  assert.equal(confirmedRecoverySellDecision({ ...position, stopLossPercent: -30 }, '700', 2100).reason, 'STOP_LOSS_HARD_25');
  assert.equal(confirmedRecoverySellDecision(position, '1250', 2100).reason, 'TAKE_PROFIT_25');
  assert.equal(confirmedRecoverySellDecision(position, '800', 601000).reason, 'TIMEOUT_600S');
  assert.equal(paperSellDecision(position, '800', 2100).reason, 'STOP_LOSS_ADAPTIVE');
});
