import { symbolKey } from './flash-metadata.mjs';

export const TRIAL_TP_PERCENT = 25;
export const TRIAL_HOLD_MS = 600_000;
export const TRIAL_STAKE_USD = 0.5;
export const QUOTE_CAP = 0.10;
export const CANDLE_FRESH_MS = 10_000;
export const ENTRY_QUOTE_MS = 20_000;
export const ARMS = ['BASELINE', 'QUOTE_CAP_10'];
export const PROFIT_LOCK_ARM = 'QUOTE_CAP_10_TP50_LOCK20';
export const SAME_NAME_EXIT_POLICY = { takeProfitPercent: 50, profitLock: { armAt: 25, floor: 20 } };
export const RECOVERY_CONFIRMED_ARM = 'QUOTE_CAP_10_CONFIRMED_SL';
export const RECOVERY_EXIT_POLICY = { version: 'recovery-confirmed-sl-v1', stopConfirmMs: 2500, hardStopPercent: -25 };

export function sameNameKey(value) {
  const key = symbolKey(value)?.replace(/\s+/g, ' ');
  return key && key !== 'syndicate token' && key !== 'unknown token' ? key : null;
}

export function priorSameNameRugs(trades) {
  const latest = new Map();
  const rugs = new Map();
  for (const row of [...trades].sort((a, b) => a.entryTime - b.entryTime)) {
    const key = sameNameKey(row.tokenName);
    if (!key || !Number.isFinite(row.entryTime)) continue;
    const distinct = (latest.get(key) ?? []).filter(prev => prev.mint !== row.mint);
    const previous = distinct[0];
    if (previous && previous.exitTime <= row.entryTime && previous.exitReason?.startsWith('RUGPULL_')) {
      rugs.set(row, { mint: previous.mint, exitAt: previous.exitTime, reason: previous.exitReason });
    }
    latest.set(key, [row, ...distinct.slice(0, 1)]);
  }
  return rugs;
}

export function closedCandles(raw, now) {
  const points = new Map();
  for (const candle of Array.isArray(raw) ? raw : []) {
    const time = Number(candle.time) + 1000;
    const price = Number(candle.close);
    if (Number.isFinite(time) && time <= now && Number.isFinite(price) && price > 0) points.set(time, { time, price });
  }
  return [...points.values()].sort((a, b) => a.time - b.time);
}

function candleSupply(raw) {
  const scales = raw.map(c => Number(c.close) * Number(c.amount) / Number(c.volume))
    .filter(s => Number.isFinite(s) && s > 0).sort((a,b) => a-b);
  return scales[Math.floor(scales.length / 2)];
}

export function recoveryAnchor(raw, referenceAt, now) {
  const points = closedCandles(raw, now).filter(p => p.time >= referenceAt - 60_000 && p.time < referenceAt);
  const last = points.at(-1);
  if (points.length < 2 || referenceAt - last.time > CANDLE_FRESH_MS) return { status: 'INITIAL_CHART_UNAVAILABLE' };
  let peak = points[0];
  let low = null;
  for (const point of points.slice(1)) {
    if (point.price >= peak.price) { peak = point; low = null; }
    else if (!low || point.price < low.price) low = point;
  }
  const drop = low ? 1 - low.price / peak.price : 0;
  if (drop <= 0.25) return { status: 'DROP_NOT_OVER_25', drop };
  const supply = candleSupply(raw.filter(c => Number(c.time) + 1000 >= referenceAt - 60_000 && Number(c.time) + 1000 < referenceAt));
  if (!supply) return { status: 'SUPPLY_UNAVAILABLE', drop };
  return { status: 'ELIGIBLE', drop, supply, peak, low, last };
}

export function postExitRecoveryAnchor(raw, exitAt, now) {
  const points = closedCandles(raw, now);
  const last = points.findLast(p => p.time <= exitAt && exitAt - p.time <= CANDLE_FRESH_MS) ??
    points.find(p => p.time > exitAt);
  const supply = candleSupply(raw.filter(c => Number(c.time) + 1000 <= now));
  return last && supply ? { status: 'ELIGIBLE', supply, peak: last, low: null, last } : null;
}

export function observeRecovery(watch, point, now) {
  if (point.time <= watch.last.time) return null;
  watch.last = point;
  if (!watch.low) {
    if (point.price >= watch.peak.price) watch.peak = point;
    else if (point.price < watch.peak.price * 0.75) watch.low = point;
    return null;
  }
  if (point.price < watch.low.price) watch.low = point;
  const target = (watch.peak.price + watch.low.price) / 2;
  if (point.price < target) return null;
  const signal = { observedAt: now, candleAt: point.time, target, peak: watch.peak, low: watch.low };
  watch.peak = point;
  watch.low = null;
  return now - point.time <= CANDLE_FRESH_MS ? signal : null;
}

export function quoteDecision(arm, quoteMcap, reference, signal, quoteAt, poolMatches) {
  if (quoteAt > signal.observedAt + ENTRY_QUOTE_MS) return 'QUOTE_WINDOW_EXPIRED';
  if (quoteMcap < signal.target) return 'BELOW_RECOVERY_LEVEL';
  if (arm !== 'QUOTE_CAP_10') return 'ACCEPT';
  if (!reference || quoteAt - reference.time > CANDLE_FRESH_MS || reference.time > quoteAt) return 'CANDLE_STALE';
  if (poolMatches === false) return 'CHART_POOL_DIFFERS';
  return quoteMcap > reference.price * (1 + QUOTE_CAP) ? 'QUOTE_ABOVE_CAP' : 'ACCEPT';
}

export function paperSellDecision(position, outLamports, at) {
  const pnlPercent = 100 * (Number(outLamports) / Number(position.inLamports) - 1);
  const { takeProfitPercent = TRIAL_TP_PERCENT, profitLock } = position;
  const reason = at >= position.at + TRIAL_HOLD_MS ? 'TIMEOUT_600S'
    : pnlPercent >= takeProfitPercent ? `TAKE_PROFIT_${takeProfitPercent}`
    : pnlPercent <= position.stopLossPercent ? 'STOP_LOSS_ADAPTIVE'
    : profitLock && position.lockArmed && pnlPercent <= profitLock.floor ? `PROFIT_LOCK_${profitLock.floor}` : null;
  return {
    reason, pnlPercent,
    ...(profitLock && { lockArmed: Boolean(position.lockArmed || (!reason && pnlPercent >= profitLock.armAt)) }),
  };
}

export function confirmedRecoverySellDecision(position, outLamports, at) {
  const decision = paperSellDecision({ ...position, stopLossPercent: -Infinity }, outLamports, at);
  const { stopConfirmMs, hardStopPercent } = position.exitPolicy;
  if (decision.reason) return { ...decision, slConfirmation: null };
  if (decision.pnlPercent <= hardStopPercent) {
    return { ...decision, reason: 'STOP_LOSS_HARD_25', slConfirmation: null };
  }
  if (decision.pnlPercent > position.stopLossPercent) {
    return { ...decision, slConfirmation: null, slPhase: position.slConfirmation ? 'SL_RECOVERED' : null };
  }
  const first = position.slConfirmation;
  if (!first) {
    return { ...decision, slConfirmation: { at, pnlPercent: decision.pnlPercent }, slPhase: 'SL_FIRST_QUOTE',
      nextSellAt: at + stopConfirmMs };
  }
  if (at < first.at + stopConfirmMs) {
    return { ...decision, slConfirmation: first, nextSellAt: first.at + stopConfirmMs };
  }
  return { ...decision, reason: 'STOP_LOSS_CONFIRMED', slConfirmation: null, slPhase: 'SL_SECOND_QUOTE' };
}

export function isNoLiquidity(result) {
  if (rateLimitKind(result.status, result.error, result.apiCode)) return false;
  if (![200, 400, 404, 422].includes(result.status) || result.ok) return false;
  return /no route|little pool hit|zero liquidity|no external pool|insufficient liquidity/i.test(result.error ?? '');
}

export function rateLimitKind(status, message, apiCode) {
  if (Number(status) === 429 || /HTTP[_ ]429\b/i.test(message ?? '')) return 'HTTP_429';
  return Number(apiCode) === 429 || /too many requests|rate[ _-]?limit/i.test(message ?? '') ? 'API_RATE_LIMIT' : null;
}
