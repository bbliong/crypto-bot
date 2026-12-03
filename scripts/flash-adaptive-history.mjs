export const ADAPTIVE_HISTORY_LIMIT = 6;
export const ADAPTIVE_HISTORY_WINDOW_MS = 2 * 60 * 60 * 1000;

// Use entry time so an old token finishing its shadow does not become a new entry.
// Keep the full history elsewhere for guard state; this limits scoring only.
export function selectAdaptiveHistory(trades, { nowMs = Date.now(), eligible = () => true } = {}) {
  const latestByMint = new Map();
  for (const trade of trades) {
    if (trade.laneId !== 'lane5' || !trade.mint || !Number.isFinite(trade.entryTime) ||
        !Number.isFinite(trade.exitTime) || trade.entryTime > nowMs || trade.exitTime > nowMs ||
        !eligible(trade)) continue;
    const previous = latestByMint.get(trade.mint);
    if (!previous || trade.entryTime > previous.entryTime ||
        (trade.entryTime === previous.entryTime && trade.exitTime > previous.exitTime)) {
      latestByMint.set(trade.mint, trade);
    }
  }
  const history = [...latestByMint.values()].sort((a, b) =>
    a.entryTime - b.entryTime || a.mint.localeCompare(b.mint));
  const cutoffMs = nowMs - ADAPTIVE_HISTORY_WINDOW_MS;
  const recent = history.filter(trade => trade.entryTime >= cutoffMs);
  const fallbackUsed = recent.length === 0 && history.length > 0;
  const selected = (recent.length ? recent : history).slice(-ADAPTIVE_HISTORY_LIMIT);
  return {
    selected,
    historySelection: {
      maxTokens: ADAPTIVE_HISTORY_LIMIT,
      windowHours: 2,
      timeBasis: 'entryTime',
      evaluatedAtMs: nowMs,
      cutoffMs,
      eligibleInWindow: recent.length,
      sampleCount: selected.length,
      fallbackUsed,
      mode: recent.length ? 'RECENT_TWO_HOURS' : fallbackUsed ? 'LAST_SIX_AFTER_IDLE' : 'NO_HISTORY',
      oldestEntryAtMs: selected[0]?.entryTime ?? null,
      newestEntryAtMs: selected.at(-1)?.entryTime ?? null,
      tokens: selected.map(trade => ({ mint: trade.mint, entryTime: trade.entryTime })),
    },
  };
}
