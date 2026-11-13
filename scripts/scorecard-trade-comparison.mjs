function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function amountInUnits(raw, decimals) {
  const value = number(raw);
  const places = number(decimals);
  if (value === null || value <= 0 || places === null || !Number.isInteger(places) || places < 0 || places > 18) return null;
  return value / (10 ** places);
}

export function getQuotedUnitPriceUsd(row) {
  const quote = row?.quote ?? {};
  const request = row?.request ?? {};
  const side = row?.ticket?.side;
  const solUsd = number(request.solUsd);
  if (solUsd === null || solUsd <= 0) return null;

  if (side === 'BUY') {
    const solIn = amountInUnits(quote.inAmount, quote.inDecimals);
    const tokenOut = amountInUnits(quote.outAmount, quote.outDecimals);
    if (solIn === null || tokenOut === null) return null;
    return solIn * solUsd / tokenOut;
  }

  if (side === 'SELL') {
    const tokenIn = amountInUnits(quote.inAmount, quote.inDecimals);
    const solOut = amountInUnits(quote.outAmount, quote.outDecimals);
    if (tokenIn === null || solOut === null) return null;
    return solOut * solUsd / tokenIn;
  }

  return null;
}

function nearestQuote(rows, side, type, targetAt, { maxBeforeMs = 0, maxAfterMs = 0, predicate = () => true } = {}) {
  return rows
    .filter(row => {
      const at = number(row?.ticket?.requestedAt);
      return row?.ticket?.side === side
        && row?.type === type
        && at !== null
        && at >= targetAt - maxBeforeMs
        && at <= targetAt + maxAfterMs
        && predicate(row)
        && getQuotedUnitPriceUsd(row) !== null;
    })
    .sort((a, b) => Math.abs((number(a.ticket.requestedAt) ?? 0) - targetAt)
      - Math.abs((number(b.ticket.requestedAt) ?? 0) - targetAt)
      || (number(b.ticket.requestedAt) ?? 0) - (number(a.ticket.requestedAt) ?? 0))[0] ?? null;
}

function publicQuote(row) {
  if (!row) return null;
  return { at: number(row.ticket.requestedAt), priceUsd: getQuotedUnitPriceUsd(row) };
}

function publicWhaleEvent(event) {
  return event ? { at: event.at, priceUsd: event.priceUsd, fullExit: event.fullExit === true } : null;
}

export function matchTradeComparison({ quotes = [], whaleEvents = [], lane, mint, openedAt, closedAt }) {
  const prefix = String(mint ?? '').slice(0, 8);
  const laneQuotes = quotes.filter(row => row?.ticket?.lane === lane && row?.ticket?.mint === mint);
  const events = whaleEvents.filter(event => event?.mintPrefix === prefix && Number.isFinite(event.at) && number(event.priceUsd) > 0);
  const buysBeforeEntry = events.filter(event => event.side === 'BUY' && event.at <= openedAt).sort((a, b) => a.at - b.at);
  const sellsBeforeExit = events.filter(event => event.side === 'SELL' && event.at <= closedAt).sort((a, b) => b.at - a.at);
  const apBuy = nearestQuote(laneQuotes, 'BUY', 'AP_PAPER_QUOTE', openedAt, {
    maxBeforeMs: 5_000,
    maxAfterMs: 5_000,
    predicate: row => row.selected === true && Number(row.probe) === 2
  });
  const apSell = nearestQuote(laneQuotes, 'SELL', 'AP_MONITOR_QUOTE', closedAt, {
    maxBeforeMs: 5_000,
    predicate: row => row.selected === true
  });

  return {
    whaleBuy: publicWhaleEvent(buysBeforeEntry[0] ?? null),
    apBuy: publicQuote(apBuy),
    whaleSell: publicWhaleEvent(sellsBeforeExit[0] ?? null),
    apSell: publicQuote(apSell)
  };
}
