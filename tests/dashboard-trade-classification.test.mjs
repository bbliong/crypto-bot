import test from 'node:test';
import assert from 'node:assert/strict';
import { isDashboardRug } from '../scripts/dashboard-ui.mjs';

test('post-rug protective exits are classified by their outcome, not the guard name', () => {
  assert.equal(isDashboardRug({ exitReason: 'POST_RUG_CAP_60S', pnlPercent: 24.1, exitPriceUsd: 0.000088 }), false);
  assert.equal(isDashboardRug({ exitReason: 'POST_RUG_CAP_60S', pnlPercent: -12, exitPriceUsd: 0.00001 }), false);
  assert.equal(isDashboardRug({ exitReason: 'POST_RUG_CAP_60S', pnlPercent: -100, exitPriceUsd: 0 }), true);
});

test('terminal losses and explicit rug events remain visible with incomplete historical prices', () => {
  assert.equal(isDashboardRug({ exitReason: 'RUGPULL_STOP_LOSS', pnlPercent: -70 }), true);
  assert.equal(isDashboardRug({ exitReason: 'DEV_EARLY_REMOVE', pnlPercent: -70 }), true);
  assert.equal(isDashboardRug({ exitReason: 'STOP_LOSS', pnlPercent: -100 }), true);
  assert.equal(isDashboardRug({ exitReason: 'STOP_LOSS', pnlPercent: -20, exitPriceUsd: 0.01 }), false);
  assert.equal(isDashboardRug({ exitReason: 'TAKE_PROFIT', pnlPercent: 35 }), false);
});
