import test from 'node:test';
import assert from 'node:assert/strict';
import { AP_QUOTE_LANE, ALL_SCORECARD_LANES, SCORECARD_LANES } from '../scripts/scorecard-lanes.mjs';

const EXPECTED_LANES = [
  's14', 's14_alpha', 's14_beta',
  's14_net10', 's14_alpha_net10', 's14_beta_net10',
  's14_net5', 's14_alpha_net5', 's14_beta_net5',
  's14_g45_net10', 's14_alpha_g45_net10', 's14_beta_g45_net10',
  's14_3m_net10', 's14_alpha_3m_net10', 's14_beta_3m_net10'
];

test('scorecard renderer covers all 15 AP paper lanes with exact quote-lane IDs', () => {
  assert.deepEqual([...ALL_SCORECARD_LANES].sort(), [...EXPECTED_LANES].sort());
  for (const key of EXPECTED_LANES) {
    assert.ok(SCORECARD_LANES[key], `missing report metadata for ${key}`);
    assert.ok(AP_QUOTE_LANE[key], `missing quote-lane mapping for ${key}`);
  }
});

test('new scenario cards label 5%, 45-second grace, and 3-minute delay variants correctly', () => {
  assert.equal(SCORECARD_LANES.s14_net5.label, 'AP1-5%');
  assert.equal(SCORECARD_LANES.s14_alpha_net5.type, 'NET5');
  assert.equal(SCORECARD_LANES.s14_g45_net10.label, 'AP1-45s-10%');
  assert.equal(SCORECARD_LANES.s14_alpha_3m_net10.label, 'AP2-3m-10%');
  assert.equal(SCORECARD_LANES.s14_beta_3m_net10.type, 'NET10');
});
