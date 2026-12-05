import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEV_HOLDING_BAND_DEFAULTS as defaults, readDevHoldingBandConfig,
  classifyDevHoldingBand, positionHoldSeconds, positionHoldExitReason } from '../scripts/flash-dev-holding-band.mjs';

test('band config falls back to legacy when absent, disabled, or malformed; reloads next signal', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dev-band-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'adaptive-behavior-config.json');
  assert.equal(readDevHoldingBandConfig(dir), null);
  for (const config of [{}, { enableD1: true }, { devHoldingBand: { ...defaults, enabled: false } },
    { devHoldingBand: { ...defaults, maxInclusive: 71 } },
    { devHoldingBand: { ...defaults, stakeFactor: '0.5' } }]) {
    writeFileSync(file, JSON.stringify(config));
    assert.equal(readDevHoldingBandConfig(dir), null);
  }
  writeFileSync(file, '{bad');
  assert.equal(readDevHoldingBandConfig(dir), null);
  writeFileSync(file, JSON.stringify({ enableD1: true, devHoldingBand: defaults }));
  assert.deepEqual(readDevHoldingBandConfig(dir), defaults);
});

test('band boundaries are exclusive at 55 and inclusive at 70', () => {
  for (const pct of [55, 70.1, 100]) assert.equal(classifyDevHoldingBand(pct, defaults), null);
  for (const pct of [61.4, 70]) {
    const band = classifyDevHoldingBand(pct, defaults);
    assert.equal(band.entryClass, 'DEV_HOLDING_BAND');
    assert.equal(band.devHoldingPct, pct);
  }
  assert.equal(classifyDevHoldingBand(61.4, null), null);
});

test('band hold cap respects shorter policy and existing guards, including later policy changes', () => {
  const position = { devHoldingBand: classifyDevHoldingBand(61.4, defaults),
    adaptiveGuard: { enabled: true, capSeconds: 90 } };
  assert.equal(positionHoldSeconds(295, position), 60);
  assert.equal(positionHoldExitReason(295, position), 'DEV_HOLDING_BAND_CAP_60S');
  assert.equal(positionHoldSeconds(45, position), 45);
  assert.equal(positionHoldSeconds(600, position), 60);
  position.adaptiveGuard.capSeconds = 30;
  assert.equal(positionHoldSeconds(295, position), 30);
  delete position.devHoldingBand;
  assert.equal(positionHoldSeconds(295, position), 30);
});
