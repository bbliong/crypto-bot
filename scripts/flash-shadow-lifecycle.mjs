import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJson, readJson } from './flash-metadata.mjs';

export const SHADOW_AMM_POLL_MS = 10_000;
export const POST_EXIT_SHADOW = 'POST_EXIT_SHADOW';
const WSOL = 'So11111111111111111111111111111111111111112';
const PUMPSWAP = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';

export function hasPumpSwapTradeLogs(logs) {
  return logs.includes(PUMPSWAP) && /Instruction: (?:Buy\w*|Sell\w*|Swap\w*)\b/i.test(logs);
}

export function shouldStartPostExitShadow({ reason, pnlPercent, exitPriceUsd, isRealTrade, laneId, stillOpenElsewhere }) {
  if (reason === 'RUNNER_SHUTDOWN' || pnlPercent <= -99 || exitPriceUsd <= 0) return false;
  return !stillOpenElsewhere || (!isRealTrade && laneId === 'lane5');
}

export function shadowRotationMatches(watch, event) {
  return ['DEV', 'LEAD_MM'].includes(event.role) && ['BUY', 'CREATE', 'ADD'].includes(event.action) &&
    !!event.mint && event.mint !== WSOL && event.mint !== watch.mint &&
    Number.isFinite(event.eventAtMs) && event.eventAtMs + 999 >= (watch.originEntryAtMs || watch.rejectedAtMs) &&
    event.eventAtMs <= event.observedAtMs + 30_000;
}

// RPC subscriptions include sells/transfers as well as entries. Require a signed
// pool creation or a swap with a positive owned token delta before declaring a rotation.
export function shadowEntryFromTransaction(tx, wallet, fallbackMint) {
  if (!tx?.meta || tx.meta.err || !['DEV', 'LEAD_MM'].includes(wallet.role)) return null;
  const keys = tx.transaction?.message?.accountKeys || [];
  const key = k => typeof k === 'string' ? k : String(k?.pubkey || '');
  if (key(keys[0]) !== wallet.addr && !keys.some(k => key(k) === wallet.addr && k?.signer === true)) return null;
  const logs = (tx.meta.logMessages || []).join(' ');
  const eventAtMs = tx.blockTime ? Number(tx.blockTime) * 1000 : null;
  if (!eventAtMs) return null;
  if (wallet.role === 'DEV' && /Instruction: (?:Initialize\w*Pool|CreatePool|InitializeMint\w*|Create\b)/i.test(logs) && fallbackMint && fallbackMint !== WSOL) {
    return { mint: fallbackMint, action: 'CREATE', eventAtMs };
  }
  if (wallet.pumpSwapBuyOnly ? !hasPumpSwapTradeLogs(logs) : !/Instruction: (?:Buy\w*|Swap\w*)\b/i.test(logs)) return null;
  const amounts = (balances, owner = wallet.addr) => {
    const out = new Map();
    for (const b of balances || []) {
      if (b.owner !== owner || !b.mint) continue;
      const raw = b.uiTokenAmount?.amount;
      if (typeof raw !== 'string' || !/^\d+$/.test(raw)) continue;
      out.set(b.mint, (out.get(b.mint) || 0n) + BigInt(raw));
    }
    return out;
  };
  const pre = amounts(tx.meta.preTokenBalances), post = amounts(tx.meta.postTokenBalances);
  const bought = [...post].filter(([mint, amount]) => mint !== WSOL && amount > (pre.get(mint) || 0n));
  if (bought.length !== 1) return null;
  const [mint] = bought[0];
  if (!wallet.pumpSwapBuyOnly) return { mint, action: 'BUY', eventAtMs };

  // A reversed PumpSwap pool can use the Sell instruction to exchange SOL for the token.
  const instructions = [...(tx.transaction.message.instructions || []),
    ...(tx.meta.innerInstructions || []).flatMap(group => group.instructions)];
  const pools = instructions.filter(ix => String(ix.programId) === PUMPSWAP && ix.accounts?.length)
    .map(ix => key(ix.accounts[0]));
  for (const pool of new Set(pools)) {
    const before = amounts(tx.meta.preTokenBalances, pool);
    const after = amounts(tx.meta.postTokenBalances, pool);
    if ((after.get(WSOL) || 0n) > (before.get(WSOL) || 0n) &&
        (after.get(mint) || 0n) < (before.get(mint) || 0n)) {
      return { mint, action: 'BUY', eventAtMs, pool };
    }
  }
  return null;
}

function streamPath(dataDir, watch) {
  if (!/^[A-Za-z0-9_-]+$/.test(watch.mint) || !Number.isFinite(watch.rejectedAtMs)) throw Error('Invalid shadow stream identity');
  return join(dataDir, 'shadow-prices', `${watch.mint}-${watch.rejectedAtMs}.jsonl`);
}

export function appendShadowPrice(dataDir, watch, source, snapshot) {
  mkdirSync(join(dataDir, 'shadow-prices'), { recursive: true });
  appendFileSync(streamPath(dataDir, watch), JSON.stringify({ source, ...snapshot }) + '\n', 'utf8');
}

export function shadowPriceHistory(dataDir, watch) {
  const path = streamPath(dataDir, watch);
  if (!existsSync(path)) return { priceSnapshots: watch.priceSnapshots, ammSnapshots: watch.ammSnapshots };
  const priceSnapshots = [], ammSnapshots = [];
  for (const line of readFileSync(path, 'utf8').split('\n').filter(Boolean)) {
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const { source, ...snapshot } = row;
    if (source === 'WS') priceSnapshots.push(snapshot);
    if (source === 'AMM') ammSnapshots.push(snapshot);
  }
  return { priceSnapshots, ammSnapshots };
}

export function saveShadowCheckpoint(dataDir, watches, actorEntries) {
  const active = [...watches.values()].map(watch => {
    const { timer, ammPoller, ammInFlight, ...rest } = watch;
    return { ...rest, uniqueBuyers: [...watch.uniqueBuyers], syndicateBundlers: [...watch.syndicateBundlers], seenHashes: [...watch.seenHashes] };
  });
  atomicJson(join(dataDir, 'shadow-active-state.json'), { version: 1, updatedAtMs: Date.now(), watches: active, actorEntries: [...actorEntries.values()] });
}

export function loadShadowCheckpoint(dataDir) {
  try { return readJson(join(dataDir, 'shadow-active-state.json'), { watches: [], actorEntries: [] }); }
  catch { return { watches: [], actorEntries: [] }; }
}
