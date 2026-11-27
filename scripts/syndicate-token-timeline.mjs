#!/usr/bin/env node
/**
 * Per-Token Syndicate Hierarchy & Chronological Timeline Analyzer
 *
 * Queries Solana RPC on-chain (read-only) for a given token mint and correlates
 * every Dev, Lead MM, and Bundler Army transaction with exact WIB timestamps,
 * offset seconds from pool creation, action (CREATE/BUY/SELL/LP_REMOVE), and SOL amounts.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const STATE_FILE = join(ROOT, 'data', 'syndicate-hierarchy', 'state.json');
const CACHE_DIR = join(ROOT, 'data', 'syndicate-hierarchy', 'token-timelines');
const TRADES_FILE = join(ROOT, 'data', 'follower-flash', 'trades.jsonl');
const REJECTED_FILE = join(ROOT, 'data', 'follower-flash', 'rejected-watches.jsonl');

const RPC_ENDPOINTS = [
  'https://solana-rpc.publicnode.com',
  'https://api.mainnet-beta.solana.com',
];

const WSOL_MINT = 'So11111111111111111111111111111111111111112';

function fmtWib(ms) {
  if (!ms) return '-';
  const d = new Date(ms + 7 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
  );
}

function fmtWibTimeOnly(ms) {
  if (!ms) return '-';
  const d = new Date(ms + 7 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

async function rpcCall(method, params, retries = 2) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const endpoint = RPC_ENDPOINTS[attempt % RPC_ENDPOINTS.length];
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 10000);
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: ctrl.signal,
      });
      clearTimeout(t);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.error) throw new Error(json.error.message || 'RPC error');
      return json.result;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    }
  }
  throw lastErr || new Error('RPC failed');
}

async function getSigsInWindow(addr, minTimeSec, maxPages = 3, pageLimit = 200) {
  const out = [];
  let before;
  for (let i = 0; i < maxPages; i++) {
    const opts = before ? { limit: pageLimit, before } : { limit: pageLimit };
    const chunk = await rpcCall('getSignaturesForAddress', [addr, opts]);
    if (!chunk || chunk.length === 0) break;
    out.push(...chunk);
    const lastBt = chunk[chunk.length - 1].blockTime || 0;
    if (chunk.length < pageLimit || (minTimeSec > 0 && lastBt < minTimeSec - 120)) break;
    before = chunk[chunk.length - 1].signature;
  }
  return out;
}

function loadSyndicateWallets() {
  if (!existsSync(STATE_FILE)) return { devs: [], leads: [], relayers: [], bundlers: [], map: new Map() };
  const state = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  const map = new Map();
  const devs = (state.devs || []).map((w) => ({ addr: w.addr, role: 'DEV', label: w.label || `Dev ${w.gen || ''}` }));
  const leads = (state.leads || []).map((w) => ({
    addr: w.addr,
    role: w.role === 'DEMOTED_EX_WHALE' ? 'BUNDLER' : 'LEAD',
    label: w.label || w.addr.slice(0, 8),
  }));
  const relayers = (state.relayers || []).map((w) => ({ addr: w.addr, role: 'RELAYER', label: w.label || w.addr.slice(0, 8) }));
  const bundlers = (state.bundlers || []).map((w) => ({ addr: w.addr, role: 'BUNDLER', label: w.label || w.addr.slice(0, 8) }));
  for (const list of [bundlers, relayers, leads, devs]) {
    for (const w of list) map.set(w.addr, w);
  }
  return { devs, leads, relayers, bundlers, map };
}

export function getRecentTokens(limit = 40) {
  const byMint = new Map();

  if (existsSync(TRADES_FILE)) {
    const lines = readFileSync(TRADES_FILE, 'utf8').trim().split('\n').filter(Boolean);
    for (const line of lines.slice(-500)) {
      try {
        const t = JSON.parse(line);
        if (!t.mint) continue;
        const prev = byMint.get(t.mint);
        const timeMs = t.entryTime || 0;
        if (!prev || t.laneId === 'lane5') {
          byMint.set(t.mint, {
            mint: t.mint,
            symbol: t.symbol || t.tokenName || t.mint.slice(0, 6),
            timeMs,
            timeWib: fmtWib(timeMs),
            source: t.isRealTrade ? 'REAL_TRADE' : 'TRADE',
            pnlPercent: t.pnlPercent ?? null,
            exitReason: t.exitReason || null,
          });
        }
      } catch {}
    }
  }

  if (existsSync(REJECTED_FILE)) {
    const lines = readFileSync(REJECTED_FILE, 'utf8').trim().split('\n').filter(Boolean);
    for (const line of lines.slice(-200)) {
      try {
        const r = JSON.parse(line);
        if (!r.mint || byMint.has(r.mint)) continue;
        const timeMs = r.poolCreatedAtMs || r.rejectedAtMs || 0;
        byMint.set(r.mint, {
          mint: r.mint,
          symbol: r.symbol || r.mint.slice(0, 6),
          timeMs,
          timeWib: fmtWib(timeMs),
          source: 'REJECTED',
          pnlPercent: null,
          exitReason: r.rejectReason ? r.rejectReason.split(' ')[0] : 'REJECTED',
        });
      } catch {}
    }
  }

  return [...byMint.values()].sort((a, b) => b.timeMs - a.timeMs).slice(0, limit);
}

function getBotTradesForMint(targetMint, t0Sec) {
  if (!existsSync(TRADES_FILE)) return [];
  const lines = readFileSync(TRADES_FILE, 'utf8').trim().split('\n').filter(Boolean);
  const trades = [];
  for (const line of lines) {
    try {
      const t = JSON.parse(line);
      if (t.mint === targetMint) trades.push(t);
    } catch {}
  }
  if (trades.length === 0) return [];

  // Prioritize Lane 5; if Lane 5 has entries, show Lane 5 (and skip noise from other paper lanes unless Lane 5 didn't enter)
  const lane5 = trades.filter((t) => t.laneId === 'lane5');
  const selected = lane5.length > 0 ? lane5 : trades.filter((t) => t.laneId === 'lane4' || t.laneId === 'lane1').slice(0, 1);

  const botEvents = [];
  for (const t of selected) {
    const isReal = Boolean(t.isRealTrade);
    const label = isReal
      ? `🤖 BOT REAL (${t.laneId.toUpperCase()})`
      : `🧪 BOT PAPER (${t.laneId.toUpperCase()})`;
    const entrySec = Math.floor((t.entryTime || 0) / 1000);
    const exitSec = Math.floor((t.exitTime || 0) / 1000);
    const stakeSol = Number(t.stakeSol || 0);
    const exitSol = Number((stakeSol * (1 + (t.pnlPercent || 0) / 100)).toFixed(4));

    botEvents.push({
      sig: null,
      blockTime: entrySec,
      timeMs: t.entryTime,
      timeWib: fmtWib(t.entryTime),
      timeOnlyWib: fmtWibTimeOnly(t.entryTime),
      offsetSec: t0Sec ? entrySec - t0Sec : 0,
      wallet: t.wallet || 'BOT',
      role: isReal ? 'BOT_REAL' : 'BOT_PAPER',
      label: `${label} · ${t.entryClassification || ''}`.trim(),
      action: 'BUY',
      solDelta: Number((-stakeSol).toFixed(4)),
      solAmount: stakeSol,
      tokenDelta: 0,
      walletTxCount: 1,
      stakeUsd: t.stakeUsd,
      pnlPercent: t.pnlPercent,
      exitReason: t.exitReason,
      err: false,
    });

    if (t.exitTime) {
      botEvents.push({
        sig: null,
        blockTime: exitSec,
        timeMs: t.exitTime,
        timeWib: fmtWib(t.exitTime),
        timeOnlyWib: fmtWibTimeOnly(t.exitTime),
        offsetSec: t0Sec ? exitSec - t0Sec : 0,
        wallet: t.wallet || 'BOT',
        role: isReal ? 'BOT_REAL' : 'BOT_PAPER',
        label: `${label} · ${t.exitReason || 'EXIT'} (${t.pnlPercent >= 0 ? '+' : ''}${t.pnlPercent}%)`,
        action: 'SELL',
        solDelta: exitSol,
        solAmount: exitSol,
        tokenDelta: 0,
        walletTxCount: 1,
        stakeUsd: t.stakeUsd,
        pnlPercent: t.pnlPercent,
        exitReason: t.exitReason,
        err: false,
      });
    }
  }
  return botEvents;
}

function attachBotTradesToTimeline(result) {
  const botEvents = getBotTradesForMint(result.mint, result.t0Sec);
  const baseEvents = (result.events || []).filter((e) => e.role !== 'BOT_REAL' && e.role !== 'BOT_PAPER');
  const merged = [...baseEvents, ...botEvents].sort((a, b) => a.timeMs - b.timeMs || a.offsetSec - b.offsetSec);
  const botBuy = botEvents.find((e) => e.action === 'BUY') || null;
  const botSell = botEvents.find((e) => e.action === 'SELL') || null;
  return {
    ...result,
    events: merged,
    summary: {
      ...(result.summary || {}),
      botRole: botBuy?.role || null,
      botEntryWib: botBuy?.timeOnlyWib || null,
      botEntryOffsetSec: botBuy?.offsetSec ?? null,
      botStakeUsd: botBuy?.stakeUsd ?? null,
      botStakeSol: botBuy?.solAmount ?? null,
      botExitWib: botSell?.timeOnlyWib || null,
      botExitOffsetSec: botSell?.offsetSec ?? null,
      botPnlPercent: botSell?.pnlPercent ?? null,
      botExitReason: botSell?.exitReason ?? null,
    },
  };
}

function parseTransactionEvent(tx, metaMatch, targetMint, t0Sec, walletMap, txCountByWallet) {
  if (!tx || !tx.meta) return null;
  const keys = (tx.transaction?.message?.accountKeys || []).map((k) => (typeof k === 'string' ? k : k.pubkey));
  const signer = keys[0] || metaMatch.wallet || '';
  const known = walletMap.get(signer) || metaMatch;
  const role = known.role || 'OTHER';
  const label = known.label || signer.slice(0, 8);

  const fee = tx.meta.fee || 0;
  const nativeDelta = (tx.meta.postBalances[0] - tx.meta.preBalances[0] + fee) / 1e9;

  // Check WSOL balance change for signer
  const preWsol = (tx.meta.preTokenBalances || [])
    .filter((b) => b.owner === signer && b.mint === WSOL_MINT)
    .reduce((acc, b) => acc + Number(b.uiTokenAmount?.uiAmount || 0), 0);
  const postWsol = (tx.meta.postTokenBalances || [])
    .filter((b) => b.owner === signer && b.mint === WSOL_MINT)
    .reduce((acc, b) => acc + Number(b.uiTokenAmount?.uiAmount || 0), 0);
  const wsolDelta = postWsol - preWsol;

  const totalSolDelta = nativeDelta + wsolDelta;

  const preTok = (tx.meta.preTokenBalances || [])
    .filter((b) => b.owner === signer && b.mint === targetMint)
    .reduce((acc, b) => acc + Number(b.uiTokenAmount?.uiAmount || 0), 0);
  const postTok = (tx.meta.postTokenBalances || [])
    .filter((b) => b.owner === signer && b.mint === targetMint)
    .reduce((acc, b) => acc + Number(b.uiTokenAmount?.uiAmount || 0), 0);
  const tokenDelta = postTok - preTok;

  const logs = (tx.meta.logMessages || []).join(' ');
  let action = 'TX';
  if (role === 'DEV' && totalSolDelta < -1 && tokenDelta < -100_000_000) {
    action = 'INIT_LP';
  } else if (role === 'DEV' && (tokenDelta >= 500_000_000 || logs.includes('InitializeMint'))) {
    action = 'CREATE_TOKEN';
  } else if (role === 'DEV' && (totalSolDelta > 5 || logs.includes('RemoveAllLiquidity') || logs.includes('RemoveLiquidity'))) {
    action = 'LP_REMOVE';
  } else if (tokenDelta > 0.0001) {
    action = 'BUY';
  } else if (tokenDelta < -0.0001) {
    action = 'SELL';
  } else if (totalSolDelta < -0.05) {
    action = 'BUY';
  } else if (totalSolDelta > 0.05) {
    action = 'SELL';
  }

  const blockTime = tx.blockTime || metaMatch.blockTime || 0;
  const timeMs = blockTime * 1000;
  return {
    sig: metaMatch.sig,
    blockTime,
    timeMs,
    timeWib: fmtWib(timeMs),
    timeOnlyWib: fmtWibTimeOnly(timeMs),
    offsetSec: t0Sec ? blockTime - t0Sec : 0,
    wallet: signer,
    role,
    label,
    action,
    solDelta: Number(totalSolDelta.toFixed(4)),
    solAmount: Number(Math.abs(totalSolDelta).toFixed(4)),
    tokenDelta: Math.round(tokenDelta),
    walletTxCount: txCountByWallet.get(signer) || 1,
    err: Boolean(tx.meta.err),
  };
}

export async function analyzeTokenTimeline(mint, { forceRefresh = false } = {}) {
  if (!mint || mint.length < 32) throw new Error('Mint address tidak valid');

  if (!existsSync(CACHE_DIR)) mkdirSync(CACHE_DIR, { recursive: true });
  const cachePath = join(CACHE_DIR, `${mint}.json`);
  if (!forceRefresh && existsSync(cachePath)) {
    try {
      const cached = JSON.parse(readFileSync(cachePath, 'utf8'));
      return attachBotTradesToTimeline({ ...cached, fromCache: true });
    } catch {}
  }

  const startedAt = Date.now();
  const { devs, leads, bundlers, map: walletMap } = loadSyndicateWallets();

  // 1. Fetch all signatures for the target mint (up to 15,000 so high-volume Mode B tokens reach true genesis)
  const allMintSigs = [];
  let before;
  for (let i = 0; i < 15; i++) {
    const opts = before ? { limit: 1000, before } : { limit: 1000 };
    const chunk = await rpcCall('getSignaturesForAddress', [mint, opts]);
    if (!chunk || chunk.length === 0) break;
    allMintSigs.push(...chunk);
    before = chunk[chunk.length - 1].signature;
    if (chunk.length < 1000) break;
  }

  if (allMintSigs.length === 0) {
    throw new Error('Tidak ditemukan transaksi on-chain untuk mint ini');
  }

  const mintSigSet = new Set(allMintSigs.map((s) => s.signature));
  const oldest = allMintSigs[allMintSigs.length - 1];
  const newest = allMintSigs[0];
  const t0Sec = oldest.blockTime || 0;
  const tEndSec = newest.blockTime || t0Sec;

  // Map sig -> matched metadata
  const matchedMap = new Map();
  const txCountByWallet = new Map();

  // Always include first 3 genesis txs + last 2 txs of the mint
  for (const s of allMintSigs.slice(-3)) {
    if (!s.err) matchedMap.set(s.signature, { sig: s.signature, blockTime: s.blockTime, role: 'GENESIS', label: 'Genesis / Creator' });
  }
  for (const s of allMintSigs.slice(0, 2)) {
    if (!s.err && !matchedMap.has(s.signature)) {
      matchedMap.set(s.signature, { sig: s.signature, blockTime: s.blockTime, role: 'END', label: 'Latest Tx' });
    }
  }

  // 2. Intersect Devs & Leads (paginated down to t0Sec)
  await Promise.all(
    [...devs, ...leads].map(async (w) => {
      try {
        const sigs = await getSigsInWindow(w.addr, t0Sec, 10, 200);
        for (const s of sigs) {
          if (!s.err && mintSigSet.has(s.signature)) {
            matchedMap.set(s.signature, { sig: s.signature, blockTime: s.blockTime, role: w.role, label: w.label, wallet: w.addr });
            txCountByWallet.set(w.addr, (txCountByWallet.get(w.addr) || 0) + 1);
          }
        }
      } catch {}
    })
  );

  // 3. Intersect Bundlers (batches of 20)
  const bundlerMatchesByWallet = new Map();
  for (let i = 0; i < bundlers.length; i += 20) {
    await Promise.all(
      bundlers.slice(i, i + 20).map(async (w) => {
        try {
          const sigs = await getSigsInWindow(w.addr, t0Sec, 2, 200);
          for (const s of sigs) {
            if (!s.err && mintSigSet.has(s.signature)) {
              txCountByWallet.set(w.addr, (txCountByWallet.get(w.addr) || 0) + 1);
              if (!bundlerMatchesByWallet.has(w.addr)) bundlerMatchesByWallet.set(w.addr, []);
              bundlerMatchesByWallet.get(w.addr).push({ sig: s.signature, blockTime: s.blockTime, role: 'BUNDLER', label: w.label, wallet: w.addr });
            }
          }
        } catch {}
      })
    );
  }

  // For each bundler wallet, pick their FIRST entry tx (and LAST exit tx if space allows)
  const bundlerFirstEntries = [];
  for (const [wallet, list] of bundlerMatchesByWallet.entries()) {
    list.sort((a, b) => a.blockTime - b.blockTime);
    bundlerFirstEntries.push(list[0]);
  }
  bundlerFirstEntries.sort((a, b) => a.blockTime - b.blockTime);

  // Add all first-entry bundler txs (cap at 70 earliest unique bundlers for fast RPC turnaround)
  for (const m of bundlerFirstEntries.slice(0, 70)) {
    if (!matchedMap.has(m.sig)) matchedMap.set(m.sig, m);
  }

  // 4. Fetch getTransaction for all selected signatures (prioritize DEV & LEAD first, then earliest bundlers up to 120)
  const allMatched = [...matchedMap.values()].sort((a, b) => (a.blockTime || 0) - (b.blockTime || 0));
  const priorityMatches = allMatched.filter((m) => m.role === 'DEV' || m.role === 'GENESIS' || m.role === 'END');
  const leadMatches = allMatched.filter((m) => m.role === 'LEAD').slice(0, 30);
  const bundlerMatches = allMatched.filter((m) => m.role === 'BUNDLER').slice(0, Math.max(0, 120 - priorityMatches.length - leadMatches.length));
  const toFetchMap = new Map();
  for (const m of [...priorityMatches, ...leadMatches, ...bundlerMatches]) toFetchMap.set(m.sig, m);
  const toFetch = [...toFetchMap.values()].sort((a, b) => (a.blockTime || 0) - (b.blockTime || 0));
  const events = [];
  for (let i = 0; i < toFetch.length; i += 10) {
    const batch = toFetch.slice(i, i + 10);
    const parsedBatch = await Promise.all(
      batch.map(async (m) => {
        try {
          const tx = await rpcCall('getTransaction', [m.sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 }]);
          return parseTransactionEvent(tx, m, mint, t0Sec, walletMap, txCountByWallet);
        } catch {
          return null;
        }
      })
    );
    for (const ev of parsedBatch) {
      if (ev && !ev.err) events.push(ev);
    }
  }

  events.sort((a, b) => a.blockTime - b.blockTime || a.offsetSec - b.offsetSec);

  // 5. Compute summary stats
  const devEvents = events.filter((e) => e.role === 'DEV');
  const leadEvents = events.filter((e) => e.role === 'LEAD');
  const bundlerEvents = events.filter((e) => e.role === 'BUNDLER');

  const leadFirst = leadEvents.find((e) => e.action === 'BUY') || leadEvents[0] || null;
  const bundlerFirst = bundlerEvents[0] || null;
  const devCreate = devEvents.find((e) => e.action === 'CREATE_TOKEN' || e.action === 'INIT_LP') || devEvents[0] || null;
  const devLpRemove = [...devEvents].reverse().find((e) => e.action === 'LP_REMOVE' || e.solDelta > 5) || null;

  // Match symbol from recent trades/rejected
  const knownMeta = getRecentTokens(150).find((t) => t.mint === mint);

  const result = {
    mint,
    symbol: knownMeta?.symbol || mint.slice(0, 6),
    analyzedAtWib: fmtWib(Date.now()),
    scanDurationMs: Date.now() - startedAt,
    t0Sec,
    t0Wib: fmtWib(t0Sec * 1000),
    tEndWib: fmtWib(tEndSec * 1000),
    durationSec: Math.max(0, tEndSec - t0Sec),
    totalMintTxs: allMintSigs.length,
    uniqueBundlersCount: bundlerMatchesByWallet.size,
    totalBundlerTxs: [...bundlerMatchesByWallet.values()].reduce((acc, l) => acc + l.length, 0),
    summary: {
      devAddr: devCreate?.wallet || null,
      devLabel: devCreate?.label || null,
      devCreateWib: devCreate?.timeOnlyWib || null,
      devLpRemoveWib: devLpRemove?.timeOnlyWib || null,
      devLpRemoveOffsetSec: devLpRemove?.offsetSec ?? null,
      devExtractedSol: devLpRemove ? Number(devLpRemove.solDelta.toFixed(2)) : 0,

      leadAddr: leadFirst?.wallet || null,
      leadLabel: leadFirst?.label || null,
      leadFirstWib: leadFirst?.timeOnlyWib || null,
      leadFirstOffsetSec: leadFirst?.offsetSec ?? null,
      leadTotalBuySol: Number(leadEvents.filter((e) => e.action === 'BUY').reduce((a, e) => a + e.solAmount, 0).toFixed(2)),
      leadTotalSellSol: Number(leadEvents.filter((e) => e.action === 'SELL').reduce((a, e) => a + e.solAmount, 0).toFixed(2)),
      leadTxCount: leadEvents.length,

      bundlerFirstWib: bundlerFirst?.timeOnlyWib || null,
      bundlerFirstOffsetSec: bundlerFirst?.offsetSec ?? null,
      bundlerFirstWaveBuySol: Number(bundlerEvents.filter((e) => e.action === 'BUY').reduce((a, e) => a + e.solAmount, 0).toFixed(2)),
    },
    events,
    fromCache: false,
  };

  try {
    writeFileSync(cachePath, JSON.stringify(result, null, 2), 'utf8');
  } catch {}

  return attachBotTradesToTimeline(result);
}
