import { createHash } from 'node:crypto';
import { Connection, PublicKey } from '@solana/web3.js';
import { getMint, getTransferFeeConfig, NATIVE_MINT } from '@solana/spl-token';
import { OnlinePumpAmmSdk, PUMP_AMM_PROGRAM_ID, buyQuoteInput, sellBaseInput } from '@pump-fun/pump-swap-sdk';
import BN from 'bn.js';
import bs58 from 'bs58';
import { positionHoldSeconds, positionHoldExitReason } from './flash-dev-holding-band.mjs';

// Paper sensitivity only. Keep pricing from the SDK and account for a 1% worse
// token fill and a 1% worse SOL fill as an approximate two-leg haircut.
export const PAPER_STRESS_PROCEEDS_MULTIPLIER = .99 ** 2;
const CREATE_POOL_DISCRIMINATOR = createHash('sha256').update('global:create_pool').digest().subarray(0, 8);

export async function readPumpSwapPoolBirth(rpcUrl, poolAddress) {
  const pool = new PublicKey(poolAddress);
  const connection = new Connection(rpcUrl, {
    commitment: 'confirmed',
    disableRetryOnRateLimit: true,
    fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(2000) }),
  });
  const recent = await connection.getSignaturesForAddress(pool, { limit: 500 });
  const earlier = recent.length === 500
    ? await connection.getSignaturesForAddress(pool, { limit: 500, before: recent.at(-1).signature })
    : [];
  if (earlier.length === 500) return null;
  const first = (earlier.length ? earlier : recent).filter(row => !row.err).at(-1);
  if (!first?.blockTime) return null;

  const tx = await connection.getParsedTransaction(first.signature, { maxSupportedTransactionVersion: 0 });
  const instructions = [
    ...(tx?.transaction.message.instructions ?? []),
    ...(tx?.meta?.innerInstructions ?? []).flatMap(group => group.instructions),
  ];
  const createsExactPool = instructions.some(ix => !('parsed' in ix) &&
    ix.programId.equals(PUMP_AMM_PROGRAM_ID) && ix.accounts[0]?.equals(pool) &&
    Buffer.from(bs58.decode(ix.data)).subarray(0, 8).equals(CREATE_POOL_DISCRIMINATOR));
  return createsExactPool ? { createdAtMs: first.blockTime * 1000, signature: first.signature } : null;
}

export function preEntryDump(samples, pool, entryAtMs) {
  let peak;
  let dump;
  for (const point of samples) {
    if (point.pool !== pool || point.atMs > entryAtMs || !(point.spotSol > 0)) continue;
    if (!peak || point.spotSol >= peak.spotSol) {
      peak = point;
      dump = undefined;
      continue;
    }
    const drop = 1 - point.spotSol / peak.spotSol;
    if (drop > .20 && (!dump || point.spotSol < dump.lowSol)) {
      dump = { baseSol: peak.spotSol, baseAtMs: peak.atMs, lowSol: point.spotSol,
        lowAtMs: point.atMs, dropPct: drop * 100, targetSol: peak.spotSol * .98 };
    }
  }
  return dump;
}

export function directExitReason({ position, now, policy, pnlPct, recovery, spotSol }) {
  const holdPosition = { ...position, adaptiveGuard: position.guard };
  const holdSeconds = positionHoldSeconds(policy.hardTimeoutSeconds, holdPosition);
  if (now >= position.entryAtMs + holdSeconds * 1000) return positionHoldExitReason(policy.hardTimeoutSeconds, holdPosition);
  if (now >= position.poolCreatedAtMs + policy.maxPoolAgeSeconds * 1000) return 'POOL_AGE_CAP';
  if (pnlPct >= policy.tpPercent) return 'TAKE_PROFIT';
  if (policy.trailingTriggerPercent > 0 && policy.trailingDistancePercent > 0 &&
      position.peakPnlPct >= policy.trailingTriggerPercent &&
      position.peakPnlPct - pnlPct >= policy.trailingDistancePercent) return 'TRAILING_STOP';
  if (pnlPct <= policy.stopLossPercent) return 'STOP_LOSS';
  if (recovery && spotSol >= recovery.targetSol && pnlPct > 0) return 'PRE_DUMP_RECOVERY';
  return undefined;
}

/** Read-only SDK access. Quotes support either orientation of an exact SOL/token pool. */
export function createPumpSwapReader(rpcUrl, publicWallet) {
  const connection = new Connection(rpcUrl, {
    commitment: 'confirmed',
    disableRetryOnRateLimit: true,
    fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(2200) }),
  });
  const sdk = new OnlinePumpAmmSdk(connection);
  const wallet = new PublicKey(publicWallet);
  const mintCache = new Map();
  const fetchMint = async (address, program) => {
    const key = address.toBase58();
    if (!mintCache.has(key)) {
      if (mintCache.size >= 200) mintCache.delete(mintCache.keys().next().value);
      mintCache.set(key, await getMint(connection, address, 'confirmed', program));
    }
    return mintCache.get(key);
  };

  return async (poolAddress, mint) => {
    const state = await sdk.swapSolanaState(new PublicKey(poolAddress), wallet);
    const { pool, poolAccountInfo, globalConfig } = state;
    if (!poolAccountInfo?.owner.equals(PUMP_AMM_PROGRAM_ID)) throw new Error('INVALID_POOL_OWNER');
    const reverse = pool.baseMint.equals(NATIVE_MINT);
    const token = reverse ? pool.quoteMint : pool.baseMint;
    if (!(reverse || pool.quoteMint.equals(NATIVE_MINT)) || token.toBase58() !== mint) {
      throw new Error('UNSUPPORTED_POOL_PAIR');
    }
    if (globalConfig.disableFlags) throw new Error('PUMP_SWAP_DISABLED_FLAGS');
    const tokenInfo = await fetchMint(token, reverse ? state.quoteTokenProgram : state.baseTokenProgram);
    if (!reverse && getTransferFeeConfig(tokenInfo)) throw new Error('UNSUPPORTED_BASE_TOKEN_TRANSFER_FEE');

    const { poolBaseAmount, poolQuoteAmount } = state;
    const effectiveQuote = poolQuoteAmount.add(pool.virtualQuoteReserves);
    const feeBuckets = pool.protocolFees.add(pool.creatorFees);
    const decimals = tokenInfo.decimals;
    const tokenScale = 10 ** decimals;
    const value = n => Number(n.toString());
    const rawSol = reverse ? poolBaseAmount : poolQuoteAmount.sub(feeBuckets);
    const empty = rawSol.lten(0) || poolBaseAmount.isZero() || effectiveQuote.lten(0) || poolQuoteAmount.sub(feeBuckets).lten(0);
    const spotSol = empty ? 0 : reverse
      ? (value(poolBaseAmount) / 1e9) / (value(effectiveQuote) / tokenScale)
      : (value(effectiveQuote) / 1e9) / (value(poolBaseAmount) / tokenScale);
    const args = {
      baseReserve: poolBaseAmount, quoteReserve: poolQuoteAmount,
      virtualQuoteReserves: pool.virtualQuoteReserves, feeBucketsTotal: feeBuckets,
      globalConfig, baseMintAccount: state.baseMintAccount, baseMint: pool.baseMint,
      coinCreator: pool.coinCreator, creator: pool.creator, feeConfig: state.feeConfig,
      quoteMint: pool.quoteMint, isMayhemMode: pool.isMayhemMode,
      creatorFeeBps: pool.creatorFeeBps, quoteTransferFee: state.quoteTransferFee,
      slippage: 0,
    };
    const buyBase = amount => buyQuoteInput({ ...args, quote: new BN(amount) }).base;
    const sellBase = amount => sellBaseInput({ ...args, base: new BN(amount) }).uiQuote;
    return {
      pool: poolAddress, atMs: Date.now(), spotSol, empty, decimals, reserveSol: value(rawSol) / 1e9,
      // "Buy" here means spending SOL. Reversed pools use the SDK sell leg.
      buy: amount => (reverse ? sellBase(amount) : buyBase(amount)).toString(),
      sell: amount => (reverse ? buyBase(amount) : sellBase(amount)).toString(),
    };
  };
}

/** Independent paper observations. It holds no signer and never submits orders. */
export class FlashPumpSwapPaper {
  constructor({ read, record, policy, solUsd }) {
    Object.assign(this, { read, record, policy, solUsd });
    this.pre = new Map();
    this.positions = new Map();
  }

  track(tracker) {
    if (this.pre.has(tracker.mint) || this.pre.size >= 4) return;
    const watch = { samples: [], busy: false };
    const observe = async () => {
      const pool = tracker.pumpSwapPoolAddress;
      if (watch.busy || !pool || tracker.removed || this.pre.get(tracker.mint) !== watch) return;
      watch.busy = true;
      try {
        const { atMs, spotSol } = await this.read(pool, tracker.mint);
        if (spotSol > 0) watch.samples.push({ atMs, spotSol, pool });
      } catch {
        // Entry records independently report why a fresh quote failed.
      } finally {
        watch.busy = false;
      }
    };
    watch.timer = setInterval(observe, 2000);
    watch.timer.unref();
    this.pre.set(tracker.mint, watch);
    void observe();
  }

  untrack(mint) {
    const watch = this.pre.get(mint);
    if (watch) clearInterval(watch.timer);
    this.pre.delete(mint);
  }

  async enter({ audit, tracker, check, stakeUsd, guard, priorityFeeSol }) {
    const requestedAtMs = Date.now();
    const { mint, id, symbol } = audit;
    const pool = tracker?.pumpSwapPoolAddress;
    const mark = (phase, fields = {}) => {
      this.record({ id, mint, symbol, pool, phase, atMs: Date.now(),
        ...(audit.scenario ? { scenario: audit.scenario } : {}), ...fields });
    };
    if (!pool) return mark('DIRECT_BUY_UNAVAILABLE', { reason: 'NO_KNOWN_PUMPSWAP_POOL' });
    if (this.positions.size >= 4) return mark('DIRECT_BUY_UNAVAILABLE', { reason: 'PAPER_MONITOR_LIMIT' });
    mark('DIRECT_BUY_REQUESTED', { requestedAtMs });
    const solUsd = this.solUsd();
    const inLamports = Math.floor(stakeUsd / solUsd * 1e9);
    try {
      const state = await this.read(pool, mint);
      const reason = check();
      if (reason || tracker.pumpSwapPoolAddress !== pool || state.empty) {
        return mark('DIRECT_BUY_UNAVAILABLE', { reason: reason || (state.empty ? 'EMPTY_POOL' : 'POOL_CHANGED') });
      }
      if (state.reserveSol < inLamports / 1e9) {
        return mark('DIRECT_BUY_UNAVAILABLE', { reason: 'RESERVE_BELOW_STAKE',
          reserveSol: state.reserveSol, inLamports, quoteLatencyMs: Date.now() - requestedAtMs });
      }
      const amount = state.buy(String(inLamports));
      if (!(Number(amount) > 0)) return mark('DIRECT_BUY_UNAVAILABLE', { reason: 'NO_TOKEN_OUT' });
      const entryAtMs = Date.now();
      const entryPriceSol = (inLamports / 1e9) / (Number(amount) / 10 ** state.decimals);
      const samples = [...(this.pre.get(mint)?.samples || []), state].sort((a, b) => a.atMs - b.atMs);
      const dump = preEntryDump(samples, pool, entryAtMs);
      const recovery = !audit.scenario && dump && dump.targetSol > entryPriceSol ? dump : null;
      const modeledFeeSol = .000005 + Math.max(0, Number(priorityFeeSol) || 0);
      const bandFields = tracker.devHoldingBand ? { entryClass: tracker.devHoldingBand.entryClass,
        devHoldingPct: tracker.devHoldingBand.devHoldingPct, devHoldingBand: { ...tracker.devHoldingBand } } : {};
      const position = {
        id, mint, pool, amount, entryAtMs, entryPriceSol, solUsd, inLamports, stakeUsd, guard,
        ...bandFields,
        poolCreatedAtMs: tracker.poolCreatedAtMs, modeledFeeSol, peakPnlPct: 0,
        mark, recovery, recoveryClosed: !recovery, busy: false, missing: 0,
      };
      mark('DIRECT_BUY_QUOTED', {
        ...bandFields,
        entryAtMs, requestedAtMs, quoteLatencyMs: entryAtMs - requestedAtMs,
        signalToEntryMs: entryAtMs - audit.rulesPassedAtMs, solUsd, stakeUsd, inLamports,
        tokenOutRaw: amount, decimals: state.decimals, entryPriceSol, entryPriceUsd: entryPriceSol * solUsd,
        reserveSol: state.reserveSol, poolSpotSol: state.spotSol, preEntrySamples: samples.length, dump, recovery, guard,
        modeledFeeSol, policy: this.policy(),
      });
      position.timer = setInterval(() => void this.tick(position), 2000);
      position.timer.unref();
      this.positions.set(id, position);
      return entryAtMs;
    } catch (error) {
      mark('DIRECT_BUY_UNAVAILABLE', { reason: error?.message || String(error) });
    }
  }

  async tick(p) {
    if (p.busy || !this.positions.has(p.id)) return;
    p.busy = true;
    const forcedOnRequest = p.forcedExit;
    try {
      const state = await this.read(p.pool, p.mint);
      if (!this.positions.has(p.id)) return;
      if (p.forcedExit !== forcedOnRequest) return;
      const outLamports = state.empty ? 0 : Number(state.sell(p.amount));
      if (!(outLamports > 0)) {
        if (++p.missing >= 2 || p.forcedExit) this.finish(p, 'DIRECT_POOL_NO_LIQUIDITY', null);
        return;
      }
      p.missing = 0;
      const now = Date.now();
      const pnlPct = (outLamports / p.inLamports - 1) * 100;
      p.peakPnlPct = Math.max(p.peakPnlPct, pnlPct);
      const policy = this.policy();
      const sample = { outLamports, pnlPct, priceSpotSol: state.spotSol,
        reserveSol: state.reserveSol, observedAtMs: state.atMs };
      const original = p.forcedExit || directExitReason({ position: p, now, policy, pnlPct });
      const recovery = p.recoveryClosed ? undefined : original || directExitReason({
        position: p, now, policy, pnlPct, recovery: p.recovery, spotSol: state.spotSol,
      });
      if (original || recovery) {
        const fill = p.forcedExit ? sample : await this.exitQuote(p);
        if (!this.positions.has(p.id)) return;
        if (p.forcedExit !== forcedOnRequest) return;
        if (fill?.noLiquidity) {
          if (recovery) this.outcome(p, 'RECOVERY_EXIT', 'DIRECT_POOL_NO_LIQUIDITY', null);
          if (original || p.forcedExit) this.finish(p, 'DIRECT_POOL_NO_LIQUIDITY', null);
        } else if (fill?.error) {
          if (recovery) this.outcome(p, 'RECOVERY_EXIT', 'DIRECT_SELL_QUOTE_UNAVAILABLE', null, fill.error);
          if (original || p.forcedExit) this.finish(p, 'DIRECT_SELL_QUOTE_UNAVAILABLE', null, fill.error);
        } else {
          if (recovery) this.outcome(p, 'RECOVERY_EXIT', p.forcedExit || recovery, fill);
          if (original || p.forcedExit) this.finish(p, p.forcedExit || original, fill);
        }
      }
    } catch (error) {
      if (!this.positions.has(p.id)) return;
      const policy = this.policy();
      const deadline = Math.min(p.entryAtMs + positionHoldSeconds(policy.hardTimeoutSeconds, { ...p, adaptiveGuard: p.guard }) * 1000,
        p.poolCreatedAtMs + policy.maxPoolAgeSeconds * 1000);
      if (p.forcedExit || Date.now() >= deadline) {
        this.finish(p, 'DIRECT_SELL_QUOTE_UNAVAILABLE', null, error?.message);
      }
    } finally {
      p.busy = false;
      if (p.forcedExit !== forcedOnRequest && this.positions.has(p.id)) void this.tick(p);
    }
  }

  async exitQuote(p) {
    const requestedAtMs = Date.now();
    try {
      const state = await this.read(p.pool, p.mint);
      const outLamports = state.empty ? 0 : Number(state.sell(p.amount));
      if (!(outLamports > 0)) return { noLiquidity: true };
      return { outLamports, pnlPct: (outLamports / p.inLamports - 1) * 100,
        priceSpotSol: state.spotSol, reserveSol: state.reserveSol, observedAtMs: state.atMs,
        quoteLatencyMs: Date.now() - requestedAtMs };
    } catch (error) {
      return { error: error?.message || String(error) };
    }
  }

  outcome(p, phase, reason, sample, error) {
    if (phase === 'RECOVERY_EXIT') p.recoveryClosed = true;
    const terminal = reason === 'DIRECT_POOL_NO_LIQUIDITY';
    const netUsd = sample
      ? ((sample.outLamports - p.inLamports) / 1e9 - p.modeledFeeSol * 2) * p.solUsd
      : terminal ? -p.stakeUsd - p.modeledFeeSol * p.solUsd : null;
    p.mark(phase, { reason, elapsedMs: Date.now() - p.entryAtMs, ...sample, netUsd,
      netUsdSlippageStress: sample ? netUsd - (sample.outLamports / 1e9) *
        (1 - PAPER_STRESS_PROCEEDS_MULTIPLIER) * p.solUsd : netUsd,
      estimatedNetworkFeeSol: terminal ? p.modeledFeeSol : p.modeledFeeSol * 2, error });
  }

  finish(p, reason, sample, error) {
    clearInterval(p.timer);
    this.positions.delete(p.id);
    if (!p.recoveryClosed) this.outcome(p, 'RECOVERY_EXIT', reason, sample, error);
    this.outcome(p, 'DIRECT_EXIT', reason, sample, error);
  }

  emergency(mint, reason) {
    for (const p of this.positions.values()) {
      if (p.mint !== mint) continue;
      p.forcedExit ??= reason;
      void this.tick(p);
    }
  }

  stop() {
    for (const p of [...this.positions.values()]) this.finish(p, 'RUNNER_STOPPED', null);
    for (const mint of this.pre.keys()) this.untrack(mint);
  }
}
