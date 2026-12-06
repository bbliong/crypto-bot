import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { symbolKey } from './flash-metadata.mjs';

const DAY_MS = 86_400_000;
const wibDay = ms => Math.floor((ms + 7 * 3_600_000) / DAY_MS);

export const D1_REJECTION = 'D1_PREV_SERIES_RUG_CEPAT';

export function d1Enabled(dataDir) {
  try {
    return JSON.parse(readFileSync(join(dataDir, 'adaptive-behavior-config.json'), 'utf8')).enableD1 === true;
  } catch { return false; }
}

// Read for each fresh entry. Missing, disabled or invalid config keeps full stake.
export function seriesStakeFactor(dataDir, seriesPos, isReentry = false) {
  if (isReentry || seriesPos !== 1) return 1;
  try {
    const config = JSON.parse(readFileSync(join(dataDir, 'adaptive-behavior-config.json'), 'utf8')).seriesStake;
    if (config?.enabled !== true) return 1;
    const factor = config.firstPositionFactor ?? 0.5;
    return typeof factor === 'number' && Number.isFinite(factor) && factor > 0 && factor <= 1 ? factor : 1;
  } catch { return 1; }
}

// Only explicit creator evidence from the shared security response. Do not infer
// creator identity from the configured dev wallet, fee payer, or pool labels.
export function gmgnCreatorFromSecurity(res) {
  const address = value => typeof value === 'string' && value.trim() ? value.trim() : null;
  return address(res?.dev?.creator_address) || address(res?.stat?.creator) ||
    (Array.isArray(res?.holders) ? res.holders.reduce((creator, h) => creator ||
      ((h?.is_creator === true || (Array.isArray(h?.maker_token_tags) && h.maker_token_tags.includes('creator')))
        ? address(h.address) : null), null) : null);
}

export function creatorForMint(dataDir, mint, gmgnCreator) {
  try {
    const watcher = JSON.parse(readFileSync(join(dataDir, '..', 'follower-dev-watcher-state.json'), 'utf8'));
    if (watcher.active && watcher.target?.mint === mint && typeof watcher.target.devWallet === 'string' && watcher.target.devWallet.trim()) {
      return { creatorId: watcher.target.devWallet, creatorSource: 'DEV_WATCHER' };
    }
  } catch { /* The independent watcher may be absent or mid-write. */ }
  return typeof gmgnCreator === 'string' && gmgnCreator.trim()
    ? { creatorId: gmgnCreator, creatorSource: 'GMGN' }
    : { creatorId: null, creatorSource: null };
}

// Descriptive labels for the quote prefix. Rebase prices to this position:
// the existing sampler can use another lane as the reference for pnlPct/sec.
function shape(trade, cutoffMs) {
  let peak = 0, low = 0, last = 0, samples = 0;
  for (const point of Array.isArray(trade.priceSnapshots) ? trade.priceSnapshots : []) {
    if (!point || point.source === 'WS') continue;
    const at = point.observedAtMs ?? (trade.entryTime + point.sec * 1000);
    if (!(at > trade.entryTime && at <= cutoffMs)) continue;
    const pnl = point.priceUsd > 0 && trade.entryPriceUsd > 0
      ? 100 * (point.priceUsd / trade.entryPriceUsd - 1) : point.pnlPct;
    if (!Number.isFinite(pnl)) continue;
    last = pnl;
    peak = Math.max(peak, pnl);
    low = Math.min(low, pnl);
    samples++;
  }
  if (samples < 2) return 'BELUM_JELAS';
  if (peak >= 10 && last > -10 && peak - last >= 5) return 'BUKIT';
  return peak < 5 && low > -5 ? 'DATAR' : 'BELUM_JELAS';
}

export function updateShape(trade, nowMs) {
  if (!trade.shapeSoFar) return;
  for (const sec of [10, 30, 60]) {
    const cutoff = trade.entryTime + sec * 1000;
    if (nowMs >= cutoff && trade.shapeSoFar[sec] == null) trade.shapeSoFar[sec] = shape(trade, cutoff);
  }
}

export function classifyOutcome(trade) {
  if (!Number.isFinite(trade.pnlPercent)) return null;
  if (trade.pnlPercent <= -99) {
    const ageMs = trade.exitTime - (trade.poolCreatedAtMs || trade.entryTime);
    return ageMs < 100_000 ? 'RUG_CEPAT' : 'RUG_LAMBAT';
  }
  const trajectory = shape(trade, trade.exitTime);
  if (trajectory === 'BUKIT' || trajectory === 'DATAR') return trajectory;
  return 'HIDUP';
}

// Only a unique leader provides evidence about a change of regime.
function dominant(counts) {
  let leader = null;
  let high = 0;
  for (const [creator, n] of counts) {
    if (n > high) { high = n; leader = creator; }
    else if (n === high) leader = null;
  }
  return leader;
}

export class BehaviorHistory {
  tokens = new Map();

  observe(trade) {
    if (trade.laneId !== 'lane5' || !trade.mint || !Number.isFinite(trade.entryTime)) return;
    const previous = this.tokens.get(trade.mint);
    if (previous && previous.entryTime > trade.entryTime) return;
    const closed = Number.isFinite(trade.exitTime) && trade.exitTime >= trade.entryTime;
    if (previous?.exitTime != null && previous.entryTime === trade.entryTime && !closed) return;
    this.tokens.set(trade.mint, {
      entryTime: trade.entryTime,
      seriesKey: symbolKey(trade.symbol) ?? trade.behaviorState?.seriesKey ?? null,
      creatorId: trade.behaviorState?.creatorId ?? null,
      exitTime: closed ? trade.exitTime : null,
      outcome: closed ? trade.behaviorOutcome ?? classifyOutcome(trade) : null,
      pnl: closed && Number.isFinite(trade.pnlPercent) ? trade.pnlPercent : null,
    });
  }

  observeD1Skip(audit) {
    if (audit.phase !== 'CANCELLED' || audit.reason !== D1_REJECTION || this.tokens.has(audit.mint)) return;
    // The skipped mint becomes the predecessor with an unknown outcome.
    // Otherwise a single fast rug could veto every subsequent mint in the series.
    this.observe({ laneId: 'lane5', mint: audit.mint, symbol: audit.symbol, entryTime: audit.recordedAtMs });
  }

  restoreD1Skips(dataDir) {
    let lines;
    try { lines = readFileSync(join(dataDir, 'adaptive-entry-waits.jsonl'), 'utf8').split('\n'); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    for (const line of lines) {
      if (!line.includes(D1_REJECTION)) continue;
      try { this.observeD1Skip(JSON.parse(line)); } catch { /* Partial audit line. */ }
    }
  }

  series(mint, symbol, atMs) {
    const seriesKey = symbolKey(symbol);
    let count = 0;
    let previous = null;
    if (seriesKey) {
      for (const [id, token] of this.tokens) {
        if (id === mint || token.seriesKey !== seriesKey || token.entryTime > atMs) continue;
        count++;
        if (!previous || token.entryTime >= previous.entryTime) previous = token;
      }
    }
    const finished = previous?.exitTime != null && previous.exitTime <= atMs;
    return { seriesKey, seriesPos: seriesKey ? count + 1 : null,
      prevSeriesOutcome: finished ? previous.outcome : null, prevSeriesPnl: finished ? previous.pnl : null };
  }

  snapshot(mint, symbol, atMs, creator) {
    const today = wibDay(atMs);
    const counts = [new Map(), new Map()];
    const stats = { n: 0, nRug: 0, nRugCepat: 0, rugRate: null, lastOutcome: null };
    let lastExit = -Infinity;
    for (const [id, token] of this.tokens) {
      if (id === mint || !token.creatorId || token.entryTime > atMs) continue;
      const countsForDay = counts[today - wibDay(token.entryTime)];
      if (countsForDay) countsForDay.set(token.creatorId, (countsForDay.get(token.creatorId) ?? 0) + 1);
      if (token.creatorId !== creator.creatorId || token.exitTime == null ||
          token.exitTime > atMs || wibDay(token.exitTime) !== today) continue;
      stats.n++;
      if (token.outcome === 'RUG_CEPAT' || token.outcome === 'RUG_LAMBAT') stats.nRug++;
      if (token.outcome === 'RUG_CEPAT') stats.nRugCepat++;
      if (token.exitTime >= lastExit) { lastExit = token.exitTime; stats.lastOutcome = token.outcome; }
    }
    if (stats.n) stats.rugRate = stats.nRug / stats.n;
    if (creator.creatorId) counts[0].set(creator.creatorId, (counts[0].get(creator.creatorId) ?? 0) + 1);
    const dominantToday = dominant(counts[0]);
    const dominantYesterday = dominant(counts[1]);
    const regimeFlag = !dominantToday || !dominantYesterday ? 'UNKNOWN'
      : dominantToday === dominantYesterday ? 'SAME' : 'CHANGED';
    return { classifierVersion: 'local-v1', capturedAtMs: atMs, ...creator, creatorStatsIntraday: stats,
      ...this.series(mint, symbol, atMs), dominantToday, dominantYesterday, regimeFlag };
  }
}
