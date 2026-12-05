import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const REENTRY_DEFAULTS = Object.freeze({
  enabled: true, maxPerMint: 2, minPostExitGainPct: 15, windowSeconds: 180, stakeFactor: 1,
});

// Capture at exit, never at startup: existing candidates retain their own rules.
export function readReentryConfig(dataDir) {
  try {
    const raw = JSON.parse(readFileSync(join(dataDir, 'adaptive-behavior-config.json'), 'utf8')).reentry;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const config = { ...REENTRY_DEFAULTS, ...raw };
    if (config.enabled !== true || !['maxPerMint', 'minPostExitGainPct', 'windowSeconds', 'stakeFactor']
      .every(key => typeof config[key] === 'number' && Number.isFinite(config[key]))) return null;
    // Omitted/null keeps the active policy cap, including for older checkpoints.
    if (config.maxPoolAgeSeconds != null && (typeof config.maxPoolAgeSeconds !== 'number' ||
        !Number.isFinite(config.maxPoolAgeSeconds) || config.maxPoolAgeSeconds <= 0)) return null;
    if (!Number.isInteger(config.maxPerMint) || config.maxPerMint < 1 || config.maxPerMint > 10 ||
        config.minPostExitGainPct <= 0 || config.minPostExitGainPct > 500 ||
        config.windowSeconds <= 0 || config.windowSeconds > 1800 ||
        config.stakeFactor <= 0 || config.stakeFactor > 2) return null;
    return config;
  } catch { return null; }
}

export function reentryNumber(trade) {
  return Number(/^REENTRY_(\d+)$/.exec(trade.entryClass || '')?.[1] || 0);
}

export function isReentryRug(trade) {
  return trade.pnlPercent <= -50 || /RUGPULL|LP_REMOVE|NO_ROUTE|NO_LIQUIDITY|DEV_EARLY_REMOVE/.test(trade.exitReason || '');
}

// Rebuilt from the full deduplicated archive and open positions. A later green
// trade, a policy change, or a restart cannot erase a mint's rug or entry count.
export class ReentryHistory {
  mints = new Map();
  observe(trade) {
    if (trade.laneId !== 'lane5' || !trade.mint) return;
    const state = this.get(trade.mint);
    this.mints.set(trade.mint, {
      count: Math.max(state.count, reentryNumber(trade)),
      blocked: state.blocked || isReentryRug(trade),
      lastExitTime: Math.max(state.lastExitTime, Number.isFinite(trade.exitTime) ? trade.exitTime : 0),
    });
  }
  get(mint) { return this.mints.get(mint) || { count: 0, blocked: false, lastExitTime: 0 }; }
}

export function createReentryCandidate(trade, position, config, history) {
  const state = history.get(trade.mint);
  if (!config || state.blocked || state.count >= config.maxPerMint ||
      !Number.isFinite(trade.pnlPercent) || trade.pnlPercent <= -50 ||
      !(trade.exitPriceUsd > 0) || !Number.isFinite(trade.exitTime) ||
      trade.exitReason === 'RUNNER_SHUTDOWN' || isReentryRug(trade) ||
      (reentryNumber(trade) > 0 && trade.pnlPercent <= 0)) return null;
  const guard = position.adaptiveGuard;
  // Continuations never inherit the parent's first-symbol window. Only its
  // post-rug window may delay the next entry.
  const guardUntilMs = guard?.enabled && guard.postRug && guard.capSeconds > 0
    ? position.entryTime + guard.capSeconds * 1000 : 0;
  return {
    config: { ...config }, number: state.count + 1,
    parentExitReason: trade.exitReason, parentPnl: trade.pnlPercent,
    parentExitTime: trade.exitTime, exitPriceUsd: trade.exitPriceUsd,
    guardUntilMs, poolMode: position.poolMode || 'MODE_A',
    poolAddress: position.poolAddress, tokenName: position.tokenName,
    // Preserve the band even when dev holdings fall before the next entry.
    devHoldingBand: position.devHoldingBand ? { ...position.devHoldingBand } : undefined,
    creatorId: position.behaviorState?.creatorId,
    allowRealOrder: position.allowRealOrder !== false,
  };
}

export function reentryBlockReason({ candidate, state, nowMs, priceUsd, watch, hasOpenPosition, pauseEntries,
  postRugUntilMs = 0 }) {
  if (!candidate?.config?.enabled) return 'REENTRY_DISABLED';
  if (state.blocked || state.lastExitTime !== candidate.parentExitTime) return 'REENTRY_CHAIN_STOPPED';
  if (state.count >= candidate.config.maxPerMint || state.count >= candidate.number) return 'REENTRY_LIMIT';
  if (nowMs > candidate.parentExitTime + candidate.config.windowSeconds * 1000) return 'REENTRY_WINDOW_EXPIRED';
  if (watch.removed || watch.lpRemovalObserved || watch.ammNoRouteCount > 0) return 'REENTRY_POOL_UNAVAILABLE';
  if (pauseEntries) return 'REENTRY_PAUSED';
  if (hasOpenPosition) return 'REENTRY_MINT_BUSY';
  if (nowMs < Math.max(candidate.guardUntilMs, postRugUntilMs)) return 'REENTRY_GUARD_ACTIVE';
  if (!(priceUsd > 0) || priceUsd < candidate.exitPriceUsd * (1 + candidate.config.minPostExitGainPct / 100)) {
    return 'REENTRY_GAIN_NOT_REACHED';
  }
}
