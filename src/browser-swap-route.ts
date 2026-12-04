import type { Page } from 'playwright';
import { setTimeout as delay } from 'node:timers/promises';

export interface SwapRouteResult {
  status: number | null;
  latencyMs: number;
  ok: boolean;
  error?: string | null;
  apiCode?: number | string | null;
  routeData?: any;
  resolvedPairAddress?: string | null;
  quote?: {
    inAmount: string | null;
    outAmount: string | null;
    inDecimals: number | null;
    outDecimals: number | null;
    priceImpactPct: string | number | null;
    exchange: string | null;
    amountInUsd: number | null;
    amountOutUsd: number | null;
  } | null;
  impliedPriceUsd?: number | null;
  solPriceUsd?: number | null;
}

export const DEFAULT_SWAP_WALLET = 'F2yWctiAKCa3EDCsXUgTQfHd1r3u5VpaWsDymkDGxqt6';
export const SOL_MINT = 'So11111111111111111111111111111111111111112';
const BIGGEST_POOL_CACHE_TTL_MS = 2_000;
type PoolResolutionCacheEntry = { address?: string; expiresAt: number; pending?: Promise<string | null> };
const biggestPoolResolutionCache = new WeakMap<object, Map<string, PoolResolutionCacheEntry>>();

function withNodeTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeoutPromise = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

async function resolveBiggestPoolAddress(page: Page, mint: string): Promise<string | null> {
  let byMint = biggestPoolResolutionCache.get(page);
  if (!byMint) {
    byMint = new Map();
    biggestPoolResolutionCache.set(page, byMint);
  }
  const now = Date.now();
  const cached = byMint.get(mint);
  if (cached && cached.expiresAt > now) {
    if (cached.address) return cached.address;
    if (cached.pending) return cached.pending;
  }

  const entry: PoolResolutionCacheEntry = { expiresAt: now + BIGGEST_POOL_CACHE_TTL_MS };
  entry.pending = withNodeTimeout(
    page.evaluate(async (tokenMint: string) => {
      try {
        const response = await fetch(`/api/v1/token_info/sol/${tokenMint}`, { credentials: 'include', signal: AbortSignal.timeout(2200) });
        const body = await response.json();
        return { status: response.status, code: body?.code, address: body?.data?.biggest_pool_address };
      } catch {
        return null;
      }
    }, mint).then((result: any) => {
      if (result?.status !== 200 || result?.code !== 0 || typeof result?.address !== 'string' || !result.address.trim()) return null;
      return result.address;
    }).catch(() => null),
    2500,
    null
  );
  byMint.set(mint, entry);

  const address = await entry.pending;
  if (byMint.get(mint) === entry) {
    if (address) byMint.set(mint, { address, expiresAt: Date.now() + BIGGEST_POOL_CACHE_TTL_MS });
    else byMint.delete(mint);
  }
  return address;
}

/**
 * Panggil GMGN Swap Route API untuk BUY token menggunakan SOL.
 * Dilakukan di dalam browser context page token GMGN dengan retry berulang jika gagal.
 */
export async function getBrowserBuySwapRoute(
  page: Page,
  mint: string,
  fromAddress: string = DEFAULT_SWAP_WALLET,
  stakeUsd: number = 5.0,
  solPriceUsd: number = 145.0,
  slippage: number = 15,
  maxRetries: number = 3,
  pairAddress?: string,
  retryDelayMs: number = 1000,
  abortIfTargetEntered?: () => boolean,
  maxPriceUsd?: number,
  forceBiggestPool: boolean = false
): Promise<SwapRouteResult> {
  // Hitung lamports berdasarkan stakeUsd / solPriceUsd
  const inputLamports = Math.floor((stakeUsd / (solPriceUsd > 0 ? solPriceUsd : 145.0)) * 1_000_000_000).toString();
  if (page.isClosed()) return { status: 499, latencyMs: 0, ok: false, error: 'PAGE_CLOSED' };
  const resolvedPairAddress = forceBiggestPool || !pairAddress
    ? await resolveBiggestPoolAddress(page, mint)
    : pairAddress;
  if (forceBiggestPool && !resolvedPairAddress)
    return { status: 424, latencyMs: 0, ok: false, error: 'BIGGEST_POOL_UNAVAILABLE', resolvedPairAddress: null };

  let lastResult: SwapRouteResult = { status: null, latencyMs: 0, ok: false, error: 'NOT_ATTEMPTED' };

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    if (page.isClosed()) {
      return { status: 499, latencyMs: 0, ok: false, error: 'PAGE_CLOSED' };
    }

    // Cek anti-chasing sebelum memulai attempt (bahkan di attempt 1)
    if (abortIfTargetEntered && abortIfTargetEntered()) {
      console.warn(`[SWAP BUY ABORT] ⛔ Target Whale sudah masuk duluan saat probe attempt #${attempt}. Membatalkan probe agar tidak beli di pucuk!`);
      return { status: 409, latencyMs: 0, ok: false, error: 'ABORT_TARGET_ALREADY_ENTERED' };
    }

    // Naikkan toleransi slippage sedikit jika retry (misal 15% -> 18% -> 22%)
    const curSlippage = attempt === 1 ? slippage : Math.min(30, slippage + (attempt - 1) * 5);

    try {
      lastResult = await withNodeTimeout(
        page.evaluate(
        async ({ mint, fromAddress, inputLamports, curSlippage, SOL_MINT, resolvedPair }) => {
          const params = new URLSearchParams({
            web_from_source: 'token_poll',
            token_in_chain: 'sol',
            token_out_chain: 'sol',
            from_address: fromAddress,
            token_in_address: SOL_MINT,
            token_out_address: mint,
            in_amount: inputLamports,
            slippage: String(curSlippage),
            is_anti_mev: 'false',
            fee: '0.0002',
            tip_fee: '0.0001',
            priority_fee: '0.0001',
            legacy: 'true',
          });
          if (resolvedPair) {
            params.set('pair_address', resolvedPair);
          }
          const t0 = performance.now();
          try {
            const res = await fetch(`/txproxy/v1/get_swap_route?${params}`, { credentials: 'include', signal: AbortSignal.timeout(4500) });
            const latency = Math.round(performance.now() - t0);
            const body = await res.json().catch(() => null);
            if (res.status === 200 && body?.code === 0 && body?.data?.quote) {
              const data = body.data;
              const q = data.quote;
              const outDecimals = q.outDecimals ?? 6;
              const tokens = q.outAmount ? Number(q.outAmount) / 10 ** outDecimals : 0;
              const amountInUsd = Number(data.amount_in_usd ?? 0);
              const amountOutUsd = Number(data.amount_out_usd ?? 0);
              const impliedPrice = tokens > 0 && amountInUsd > 0 ? amountInUsd / tokens : null;
              const solPrice = Number(data.token_in_price ?? 0) || null;

              return {
                status: res.status,
                latencyMs: latency,
                ok: true,
                resolvedPairAddress: resolvedPair ?? null,
                routeData: data,
                quote: {
                  inAmount: q.inAmount ?? null,
                  outAmount: q.outAmount ?? null,
                  inDecimals: q.inDecimals ?? null,
                  outDecimals: q.outDecimals ?? null,
                  priceImpactPct: q.priceImpactPct ?? null,
                  exchange: data.exchange ?? null,
                  amountInUsd,
                  amountOutUsd,
                },
                impliedPriceUsd: impliedPrice,
                solPriceUsd: solPrice,
              };
            }
            return {
              status: res.status,
              latencyMs: latency,
              ok: false,
              error: body?.msg || body?.message || `HTTP_${res.status}`,
              apiCode: body?.code ?? null,
              routeData: body?.data ?? null,
              resolvedPairAddress: resolvedPair ?? null,
            };
          } catch (e: any) {
            return {
              status: null,
              latencyMs: Math.round(performance.now() - t0),
              ok: false,
              error: e?.message || 'NETWORK_FETCH_ERROR',
              resolvedPairAddress: resolvedPair ?? null,
            };
          }
        },
        { mint, fromAddress, inputLamports, curSlippage, SOL_MINT, resolvedPair: resolvedPairAddress }
      ),
      5500,
      { status: 408, latencyMs: 5500, ok: false, error: 'BROWSER_EVAL_TIMEOUT_5500MS', resolvedPairAddress: resolvedPairAddress ?? null }
      );

      if (lastResult.ok) {
        if (abortIfTargetEntered && abortIfTargetEntered()) {
          console.warn(`[SWAP BUY ABORT] ⛔ Target Whale terdeteksi masuk duluan pasca evaluasi rute. Membatalkan buy agar tidak beli di pucuk!`);
          return { status: 409, latencyMs: lastResult.latencyMs, ok: false, error: 'ABORT_TARGET_ALREADY_ENTERED' };
        }
        if (maxPriceUsd && maxPriceUsd > 0 && lastResult.impliedPriceUsd && lastResult.impliedPriceUsd > maxPriceUsd) {
          console.warn(`[SWAP BUY ABORT] 🚫 Harga kuotasi swap AMM ($${lastResult.impliedPriceUsd.toFixed(8)}) melebihi batas Ground Zero ($${maxPriceUsd.toFixed(8)}). Terdeteksi harga sudah terpompa! Membatalkan buy (Anti-Pucuk).`);
          return { status: 422, latencyMs: lastResult.latencyMs, ok: false, error: `ABORT_PRICE_CAP_EXCEEDED (Price $${lastResult.impliedPriceUsd.toFixed(8)} > $${maxPriceUsd.toFixed(8)})` };
        }
        return lastResult;
      }
    } catch (err: any) {
      lastResult = { status: 500, latencyMs: 0, ok: false, error: err?.message || 'EVALUATE_EXCEPTION' };
    }

    if (attempt < maxRetries) {
      if (abortIfTargetEntered && abortIfTargetEntered()) {
        console.warn(`[SWAP BUY ABORT] ⛔ Target Whale sudah masuk duluan saat retry #${attempt}. Membatalkan probe agar tidak beli di pucuk!`);
        return { status: 409, latencyMs: 0, ok: false, error: 'ABORT_TARGET_ALREADY_ENTERED' };
      }
      const waitMs = retryDelayMs > 0 ? retryDelayMs : 1000;
      console.warn(`[SWAP BUY RETRY] Attempt #${attempt}/${maxRetries} gagal (${lastResult.error}). Menunggu ${waitMs}ms untuk indeks likuiditas AMM...`);
      await delay(waitMs);
      if (abortIfTargetEntered && abortIfTargetEntered()) {
        console.warn(`[SWAP BUY ABORT] ⛔ Target Whale sudah masuk duluan saat jeda retry #${attempt}. Membatalkan probe agar tidak beli di pucuk!`);
        return { status: 409, latencyMs: 0, ok: false, error: 'ABORT_TARGET_ALREADY_ENTERED' };
      }
    }
  }

  return lastResult;
}

/**
 * Panggil GMGN Swap Route API untuk SELL token ke SOL.
 * Dilakukan di dalam browser context page token GMGN dengan retry berulang jika gagal.
 */
export async function getBrowserSellSwapRoute(
  page: Page,
  mint: string,
  fromAddress: string = DEFAULT_SWAP_WALLET,
  inputTokenAmountBaseUnits: string,
  tokenDecimals: number = 6,
  slippage: number = 20,
  maxRetries: number = 5,
  pairAddress?: string,
  autoRoute = false
): Promise<SwapRouteResult> {
  if (page.isClosed()) return { status: 499, latencyMs: 0, ok: false, error: 'PAGE_CLOSED' };
  const resolvedPairAddress = autoRoute ? undefined : pairAddress || await resolveBiggestPoolAddress(page, mint);
  let lastResult: SwapRouteResult = { status: null, latencyMs: 0, ok: false, error: 'NOT_ATTEMPTED' };

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    if (page.isClosed()) {
      return { status: 499, latencyMs: 0, ok: false, error: 'PAGE_CLOSED' };
    }

    // Naikkan toleransi slippage jika retry (15% -> 20% -> 25%)
    const curSlippage = attempt === 1 ? slippage : Math.min(35, slippage + (attempt - 1) * 5);

    try {
      lastResult = await withNodeTimeout(
        page.evaluate(
        async ({ mint, fromAddress, inputTokenAmountBaseUnits, tokenDecimals, curSlippage, SOL_MINT, resolvedPair }) => {
          const params = new URLSearchParams({
            web_from_source: 'token_poll',
            token_in_chain: 'sol',
            token_out_chain: 'sol',
            from_address: fromAddress,
            token_in_address: mint,
            token_out_address: SOL_MINT,
            in_amount: inputTokenAmountBaseUnits,
            slippage: String(curSlippage),
            is_anti_mev: 'false',
            fee: '0.0002',
            tip_fee: '0.0001',
            priority_fee: '0.0001',
            legacy: 'true',
          });
          if (resolvedPair) {
            params.set('pair_address', resolvedPair);
          }
          const t0 = performance.now();
          try {
            const res = await fetch(`/txproxy/v1/get_swap_route?${params}`, { credentials: 'include', signal: AbortSignal.timeout(4500) });
            const latency = Math.round(performance.now() - t0);
            const body = await res.json().catch(() => null);
            if (res.status === 200 && body?.code === 0 && body?.data?.quote) {
              const data = body.data;
              const q = data.quote;
              const inDecimals = q.inDecimals ?? tokenDecimals;
              const tokens = Number(inputTokenAmountBaseUnits) / 10 ** inDecimals;
              const amountInUsd = Number(data.amount_in_usd ?? 0);
              const amountOutUsd = Number(data.amount_out_usd ?? 0);
              // Nilai token per unit saat sell = amountOutUsd / tokens
              const impliedPrice = tokens > 0 && amountOutUsd > 0 ? amountOutUsd / tokens : null;
              const solPrice = Number(data.token_out_price ?? 0) || null;

              return {
                status: res.status,
                latencyMs: latency,
                ok: true,
                routeData: data,
                quote: {
                  inAmount: q.inAmount ?? null,
                  outAmount: q.outAmount ?? null,
                  inDecimals: q.inDecimals ?? null,
                  outDecimals: q.outDecimals ?? null,
                  priceImpactPct: q.priceImpactPct ?? null,
                  exchange: data.exchange ?? null,
                  amountInUsd,
                  amountOutUsd,
                },
                impliedPriceUsd: impliedPrice,
                solPriceUsd: solPrice,
              };
            }
            return {
              status: res.status,
              latencyMs: latency,
              ok: false,
              error: body?.msg || body?.message || `HTTP_${res.status}`,
              apiCode: body?.code ?? null,
              routeData: body?.data ?? null,
              resolvedPairAddress: resolvedPair ?? null,
            };
          } catch (e: any) {
            return {
              status: null,
              latencyMs: Math.round(performance.now() - t0),
              ok: false,
              error: e?.message || 'NETWORK_FETCH_ERROR',
              resolvedPairAddress: resolvedPair ?? null,
            };
          }
        },
        { mint, fromAddress, inputTokenAmountBaseUnits, tokenDecimals, curSlippage, SOL_MINT, resolvedPair: resolvedPairAddress }
      ),
      5000,
      { status: 408, latencyMs: 5000, ok: false, error: 'BROWSER_EVAL_TIMEOUT_5000MS', resolvedPairAddress: resolvedPairAddress ?? null }
      );

      if (lastResult.ok) {
        return lastResult;
      }
    } catch (err: any) {
      lastResult = { status: 500, latencyMs: 0, ok: false, error: err?.message || 'EVALUATE_EXCEPTION' };
    }

    if (attempt < maxRetries) {
      const waitMs = 250;
      console.warn(`[SWAP SELL RETRY] Attempt #${attempt}/${maxRetries} gagal (${lastResult.error}). Mencoba ulang slippage=${Math.min(35, slippage + attempt * 5)}% dalam ${waitMs}ms...`);
      await delay(waitMs);
    }
  }

  return lastResult;
}

export interface DualSellSwapResult {
  quote1: SwapRouteResult;
  quote2: SwapRouteResult;
  priceDeltaPct: number | null;
  avgPriceUsd: number | null;
}

/**
 * Panggil GMGN Swap Route API untuk SELL sebanyak 2 kali dengan jeda gapMs (default 1000ms).
 * Digunakan untuk memverifikasi stabilitas quote swap sebelum/saat eksekusi exit.
 */
export async function getBrowserDualSellSwapRoute(
  page: Page,
  mint: string,
  fromAddress: string = DEFAULT_SWAP_WALLET,
  inputTokenAmountBaseUnits: string,
  tokenDecimals: number = 6,
  slippage: number = 15,
  gapMs: number = 1000
): Promise<DualSellSwapResult> {
  const quote1 = await getBrowserSellSwapRoute(page, mint, fromAddress, inputTokenAmountBaseUnits, tokenDecimals, slippage);
  await delay(gapMs);
  const quote2 = await getBrowserSellSwapRoute(page, mint, fromAddress, inputTokenAmountBaseUnits, tokenDecimals, slippage);

  let priceDeltaPct: number | null = null;
  let avgPriceUsd: number | null = null;

  const p1 = quote1.impliedPriceUsd;
  const p2 = quote2.impliedPriceUsd;

  if (p1 !== null && p1 !== undefined && p2 !== null && p2 !== undefined && p1 > 0) {
    priceDeltaPct = ((p2 - p1) / p1) * 100;
    avgPriceUsd = (p1 + p2) / 2;
  } else if (p2 !== null && p2 !== undefined) {
    avgPriceUsd = p2;
  } else if (p1 !== null && p1 !== undefined) {
    avgPriceUsd = p1;
  }

  return { quote1, quote2, priceDeltaPct, avgPriceUsd };
}
