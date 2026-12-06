import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import bs58 from 'bs58';

// Program IDs, never GMGN exchange labels. Eo7… is legacy DAMM v1;
// cpamdp… is DAMM v2 (MeteoraAg/docs, developer-guides/damm-v2/changelog.mdx).
export const METEORA_DAMM_V2_PROGRAM = 'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG';
const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
const wallet = value => {
  try { return typeof value === 'string' && bs58.decode(value).length === 32; } catch { return false; }
};

// Read at each entry. Require every field: a partial/malformed config must not
// silently activate a different guard, and no enabled defaults are injected.
export function readFactoryGuardConfig(dataDir) {
  try {
    const raw = JSON.parse(readFileSync(join(dataDir, 'adaptive-behavior-config.json'), 'utf8')).factoryGuard;
    if (!raw || raw.enabled !== true || !Array.isArray(raw.wallets) || !raw.wallets.length ||
        !raw.wallets.every(wallet) || typeof raw.starterSkipEnabled !== 'boolean' ||
        !['freshPoolAgeCapSeconds', 'freshMaxEntryPoolAgeSeconds', 'reentryPoolAgeCapSeconds',
          'starterSkipMaxPoolAgeSeconds'].every(key => positive(raw[key]))) return null;
    return { enabled: true, wallets: [...new Set(raw.wallets)],
      freshPoolAgeCapSeconds: raw.freshPoolAgeCapSeconds,
      freshMaxEntryPoolAgeSeconds: raw.freshMaxEntryPoolAgeSeconds,
      reentryPoolAgeCapSeconds: raw.reentryPoolAgeCapSeconds,
      starterSkipEnabled: raw.starterSkipEnabled, starterSkipMaxPoolAgeSeconds: raw.starterSkipMaxPoolAgeSeconds };
  } catch { return null; }
}

export const isFactoryCreator = (config, creatorId) => Boolean(config?.enabled && config.wallets.includes(creatorId));

export function factoryEntryAgeBlockReason(config, creatorId, poolAgeSeconds, isReentry = false) {
  return isFactoryCreator(config, creatorId) && !isReentry && Number.isFinite(poolAgeSeconds) &&
    poolAgeSeconds > config.freshMaxEntryPoolAgeSeconds ? 'FACTORY_ENTRY_TOO_OLD' : undefined;
}

export function factoryStarterSkip(config, creatorId, programId, poolAgeSeconds, isReentry = false) {
  return isFactoryCreator(config, creatorId) && !isReentry && config.starterSkipEnabled &&
    programId === METEORA_DAMM_V2_PROGRAM && Number.isFinite(poolAgeSeconds) && poolAgeSeconds >= 0 &&
    poolAgeSeconds <= config.starterSkipMaxPoolAgeSeconds;
}

export function factoryPositionState(config, creatorId, { policyCap, reentryCap, entryTime, poolCreatedAtMs, devHoldingBand }) {
  if (!isFactoryCreator(config, creatorId)) return {};
  const isReentry = positive(reentryCap);
  const factoryPoolAgeCapSeconds = isReentry ? config.reentryPoolAgeCapSeconds : config.freshPoolAgeCapSeconds;
  const cap = Math.min(isReentry ? reentryCap : policyCap, factoryPoolAgeCapSeconds);
  // BAND is a hold deadline measured from entry. Convert it to pool age before
  // comparing deadlines; min(pool-age cap, 60) would wrongly kill late reentries.
  const bandAgeCap = positive(devHoldingBand?.timeoutCapSeconds) && Number.isFinite(entryTime) && Number.isFinite(poolCreatedAtMs)
    ? (entryTime - poolCreatedAtMs) / 1000 + devHoldingBand.timeoutCapSeconds : Infinity;
  return { factoryPool: true, factoryPoolAgeCapSeconds, factoryExitCapSeconds: Math.min(cap, bandAgeCap) };
}

export function positionPoolAgeExitCapSeconds(position, policyCap) {
  if (position.laneId !== 'lane5') return policyCap;
  const state = position.behaviorState;
  const base = positive(state?.reentryPoolAgeCapSeconds) ? state.reentryPoolAgeCapSeconds : policyCap;
  if (state?.factoryPool !== true) return base;
  // Retain the configured bound separately from the entry-time effective cap.
  // Policy reviews may tighten OR relax the policy component for an open fresh
  // position; they must never remove its captured factory/BAND protection.
  const factoryCap = positive(state.factoryPoolAgeCapSeconds) ? state.factoryPoolAgeCapSeconds : state.factoryExitCapSeconds;
  if (!positive(factoryCap)) return base;
  const bandAgeCap = positive(position.devHoldingBand?.timeoutCapSeconds) &&
      Number.isFinite(position.entryTime) && Number.isFinite(position.poolCreatedAtMs)
    ? (position.entryTime - position.poolCreatedAtMs) / 1000 + position.devHoldingBand.timeoutCapSeconds : Infinity;
  return Math.min(base, factoryCap, bandAgeCap);
}

// Cache by mint AND pool: migration must not reuse an old venue. Cache only
// successful owners; transient RPC failures can recover on the next attempt.
export class FactoryPoolVenueResolver {
  cache = new Map();
  constructor(readOwner, knownPrograms) { this.readOwner = readOwner; this.knownPrograms = knownPrograms; }
  async resolve(mint, pool) {
    if (!pool) return null;
    const prior = this.cache.get(mint);
    if (prior?.pool === pool) return prior.programId;
    try {
      const programId = await this.readOwner(pool);
      if (!this.knownPrograms[programId]) return null;
      this.cache.delete(mint);
      this.cache.set(mint, { pool, programId });
      if (this.cache.size > 512) this.cache.delete(this.cache.keys().next().value);
      return programId;
    } catch { return null; }
  }
}
