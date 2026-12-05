import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveHoldSeconds, holdExitReason } from './flash-adaptive-guards.mjs';

export const DEV_HOLDING_BAND = 'DEV_HOLDING_BAND';
export const DEV_HOLDING_BAND_DEFAULTS = Object.freeze({
  enabled: true, minExclusive: 55, maxInclusive: 70, stakeFactor: 0.5, timeoutCapSeconds: 60,
});

// Capture once per signal, like enableD1. Missing/invalid config preserves the old gate.
export function readDevHoldingBandConfig(dataDir) {
  try {
    const raw = JSON.parse(readFileSync(join(dataDir, 'adaptive-behavior-config.json'), 'utf8')).devHoldingBand;
    if (!raw || raw.enabled !== true) return null;
    const config = { ...DEV_HOLDING_BAND_DEFAULTS, ...raw };
    if (!['minExclusive', 'maxInclusive', 'stakeFactor', 'timeoutCapSeconds']
      .every(key => typeof config[key] === 'number' && Number.isFinite(config[key]))) return null;
    // Never let a malformed band admit >70%, or enlarge normal stake/hold limits.
    if (config.minExclusive < 55 || config.maxInclusive > 70 || config.minExclusive >= config.maxInclusive ||
        config.stakeFactor <= 0 || config.stakeFactor > 1 ||
        config.timeoutCapSeconds <= 0 || config.timeoutCapSeconds > 60) return null;
    return config;
  } catch { return null; }
}

export function classifyDevHoldingBand(devHoldingPct, config) {
  return config?.enabled && devHoldingPct > config.minExclusive && devHoldingPct <= config.maxInclusive
    ? { entryClass: DEV_HOLDING_BAND, devHoldingPct, ...config } : null;
}

export function positionHoldSeconds(policyHold, position) {
  return Math.min(effectiveHoldSeconds(policyHold, position.adaptiveGuard),
    position.devHoldingBand?.timeoutCapSeconds ?? Infinity);
}

export function positionHoldExitReason(policyHold, position) {
  const hold = positionHoldSeconds(policyHold, position);
  return position.devHoldingBand && hold === position.devHoldingBand.timeoutCapSeconds
    ? `${DEV_HOLDING_BAND}_CAP_${hold}S` : holdExitReason(policyHold, position.adaptiveGuard);
}
