export const DUMP_RECOVERY_EXIT = 'DUMP_RECOVERY_70';

export function dumpRecoveryForEntry(candles, quoteAtMs, entryPriceUsd) {
  if (!Array.isArray(candles) || !Number.isFinite(quoteAtMs) || !(entryPriceUsd > 0)) return null;

  const points = candles.map(candle => ({
    atMs: Number(candle.time) + 1000,
    close: Number(candle.close),
    volume: Number(candle.volume),
    amount: Number(candle.amount),
  })).filter(point => point.atMs >= quoteAtMs - 60_000 && point.atMs < quoteAtMs &&
    Number.isFinite(point.close) && point.close > 0).sort((a, b) => a.atMs - b.atMs);
  if (points.length < 2 || quoteAtMs - points.at(-1).atMs > 10_000) return null;

  let peak = points[0];
  let dump;
  for (const point of points.slice(1)) {
    if (point.close >= peak.close) {
      peak = point;
      dump = undefined;
    } else if (point.close < peak.close * 0.8 && (!dump || point.close < dump.low.close)) {
      dump = { peak, low: point };
    }
  }
  if (!dump) return null;

  // Infer the chart's historical supply basis from traded USD and token quantity.
  const scales = points.filter(point => point.volume > 0 && point.amount > 0)
    .map(point => point.close * point.amount / point.volume)
    .filter(scale => Number.isFinite(scale) && scale > 0).sort((a, b) => a - b);
  const supplyBasis = scales[Math.floor(scales.length / 2)];
  if (!supplyBasis) return null;
  const preDumpPriceUsd = dump.peak.close / supplyBasis;
  if (preDumpPriceUsd <= entryPriceUsd) return null;

  return {
    quoteAtMs,
    peakAtMs: dump.peak.atMs,
    lowAtMs: dump.low.atMs,
    dropPercent: (1 - dump.low.close / dump.peak.close) * 100,
    preDumpPriceUsd,
    targetPriceUsd: entryPriceUsd + (preDumpPriceUsd - entryPriceUsd) * 0.7,
    supplyBasis,
  };
}
