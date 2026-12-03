const WSOL = 'So11111111111111111111111111111111111111112';

export function describeSwapRoute(result, side, mint) {
  const plan = result.routeData?.quote?.routePlan;
  const hops = (Array.isArray(plan) ? plan : [])
    .map(({ swapInfo = {} }) => ({
      pool: swapInfo.ammKey, dex: swapInfo.label,
      inputMint: swapInfo.inputMint, outputMint: swapInfo.outputMint,
    }));
  const tokenHops = hops.filter(h => (side === 'BUY' ? h.outputMint : h.inputMint) === mint);
  const metadataAvailable = hops.some(h => h.inputMint || h.outputMint);
  const relevant = metadataAvailable ? tokenHops : hops.length === 1 ? hops : [];
  const pools = [...new Set(relevant.map(h => h.pool).filter(Boolean))];
  const nativeEnd = side === 'BUY' ? hops[0]?.inputMint : hops.at(-1)?.outputMint;
  return {
    hops, pools,
    exchange: result.quote?.exchange ?? null,
    requestedPool: result.resolvedPairAddress ?? null,
    usable: Boolean(result.ok && /^[0-9]+$/.test(result.quote?.outAmount ?? '') && Number(result.quote.outAmount) > 0 &&
      (!metadataAvailable || (tokenHops.length > 0 && (!nativeEnd || nativeEnd === WSOL)))),
    error: result.error ?? null,
    outAmount: result.quote?.outAmount ?? null,
    latencyMs: result.latencyMs,
  };
}

export function matchesRequestedPool(route, pool) {
  return route.usable && route.pools.length === 1 && route.pools[0] === pool;
}

export async function selectSellQuote({ primary, fallback, mint, pool, record }) {
  const first = await primary();
  const firstRoute = describeSwapRoute(first, 'SELL', mint);
  record?.('PRIMARY', firstRoute);
  if (firstRoute.usable && (!pool || matchesRequestedPool(firstRoute, pool))) return first;
  const second = await fallback();
  const secondRoute = describeSwapRoute(second, 'SELL', mint);
  record?.('FALLBACK', secondRoute);
  if (secondRoute.usable && (!firstRoute.usable || BigInt(secondRoute.outAmount) > BigInt(firstRoute.outAmount))) return second;
  if (firstRoute.usable) return first;
  if (second.ok) return { ...second, ok: false, error: 'INVALID_SELL_ROUTE' };
  return second;
}
