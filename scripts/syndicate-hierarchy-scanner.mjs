#!/usr/bin/env node
/**
 * Syndicate Hierarchy & Rotation Intelligence Scanner (Standalone, Read-Only On-Chain)
 *
 * Completely isolated from trading workers and Chrome CDP.
 * Queries Solana RPC directly to map and monitor:
 *   Tier 1: Dev Lineage Chain (Dev 1..8 + auto-discovery of Dev 9+ via >=100 SOL handoffs)
 *   Tier 2: Chokepoint Relayers (GWMHifiB permanent Lead relayer, B7StC42h ex-whale relayer, + new relayers)
 *   Tier 3: Lead MM & Ex-Whale (F393sG5z anchor, 3azG8rmt demoted whale, + auto-discovered new Leads)
 *   Tier 4: Bundler Volume Army (Core 23 bundlers + freshly discovered 2.00 SOL batch recipients)
 *
 * Persists:
 *   - data/syndicate-hierarchy/state.json
 *   - data/syndicate-hierarchy/history.jsonl (30-minute snapshot timeline)
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const DATA_DIR = join(ROOT, 'data', 'syndicate-hierarchy');
export const STATE_FILE = join(DATA_DIR, 'state.json');
export const HISTORY_FILE = join(DATA_DIR, 'history.jsonl');

const RPC_ENDPOINTS = [
  'https://solana-rpc.publicnode.com',
  'https://api.mainnet-beta.solana.com',
];

const METEORA_LP_DESTINATIONS = new Set([
  'Hri2iXrosRDLbWeGXVkzp2aFV2J2qnTshvuNkgjxuCBA', // Observed Meteora DAMM v2 LP init vault/authority
]);

const WSOL_MINT = 'So11111111111111111111111111111111111111112';

// ── Seeded Verified On-Chain Hierarchy ──────────────────────────────────────
const SEED_DEVS = [
  { addr: '7J3b2sruLiMpqDFE7wynuZxXJDteQMSYiTJZmo5gPqjx', gen: 4, label: 'Dev 4 (25 Nov Siang)', note: 'Funded 3azG8rmt (30 SOL) & F393sG5z via GWMHifiB' },
  { addr: 'BvhEc2FphKVWCXuo4zVHUCDjNynZPr4DeR5qurumLBH7', gen: 5, label: 'Dev 5 (25 Nov Malam)', note: 'Funded 3azG8rmt + F393sG5z + 2-SOL army' },
  { addr: 'GiCw479Kttyqt1iqPAaiVMP2cEXGLHqEXcPZNp2ctVc2', gen: 6, label: 'Dev 6 (26 Nov Dini Hari)', note: 'Estafet 260.14 SOL -> Dev 7 (04:05 WIB)' },
  { addr: 'B7ghADk8orw7uxoNRtzyyzpoVbNs3q9CuDW4TivFSPoc', gen: 7, label: 'Dev 7 (26 Nov Pagi)', note: 'Estafet 369.65 SOL -> Dev 8 (09:41 WIB)' },
  { addr: '9E1A9N841pexJxw6mfD5dvsa5aDDBGR2hCoj9TVjoMqR', gen: 8, label: 'Dev 8 (Active Current)', note: 'Deployed SpaceXCoin/DARKCAT, active DAMM v2 creator' },
];

const SEED_HANDOFFS = [
  {
    fromDev: 'GiCw479Kttyqt1iqPAaiVMP2cEXGLHqEXcPZNp2ctVc2',
    relayer: '9AJ7jxdWsMHoHbGnTzKPrpB2SrRGssXbVM2ijJWMSufP',
    toDev: 'B7ghADk8orw7uxoNRtzyyzpoVbNs3q9CuDW4TivFSPoc',
    sol: 260.14,
    timeWib: '2026-11-26 04:05:26',
  },
  {
    fromDev: 'B7ghADk8orw7uxoNRtzyyzpoVbNs3q9CuDW4TivFSPoc',
    relayer: 'GHaPF7dFsWDBVUP5XfdRfLNYpzJgM9BrfJ9vgRBQnWiQ',
    toDev: '9E1A9N841pexJxw6mfD5dvsa5aDDBGR2hCoj9TVjoMqR',
    sol: 369.65,
    timeWib: '2026-11-26 09:41:36',
  },
];

const SEED_RELAYERS = [
  {
    addr: 'GWMHifiBv4FJ8SCwAuUuiHiVYanc154mTupRWeaZTUqG',
    label: 'Lead MM Permanent Relayer',
    role: 'LEAD_RELAYER',
    expectedTarget: 'F393sG5z8sjAWMTehMnpPizNKfkTYMoieXuYQRwrXyUk',
    note: 'Chokepoint permanen 5 generasi Dev (26–50 SOL -> Lead MM). Jika kirim >=15 SOL ke alamat baru = Lead MM baru!',
  },
  {
    addr: 'B7StC42h126Hmtkw4GoRMcaHA5ZuKawfa9fCSTV6UMSj',
    label: 'Ex-Whale 30-SOL Relayer',
    role: 'CO_LEAD_RELAYER',
    expectedTarget: '3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34',
    note: 'Pernah menyuntik 511.36 SOL (17x 30 SOL) ke 3azG8rmt (25 Nov). Nonaktif sejak 22:19 WIB.',
  },
];

const SEED_LEADS = [
  {
    addr: 'F393sG5z8sjAWMTehMnpPizNKfkTYMoieXuYQRwrXyUk',
    label: 'Lead MM Anchor (F393sG5z)',
    role: 'ACTIVE_LEAD',
    note: 'Lead MM utama penerima 41–50 SOL via GWMHifiB lintas 5 generasi Dev.',
  },
  {
    addr: '3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34',
    label: 'Ex-Whale -> Bundler (3azG8rmt)',
    role: 'DEMOTED_EX_WHALE',
    note: 'Dulu Co-Lead 30–154 SOL (25 Nov), turun kasta jadi bundler 2 SOL (26 Nov dini hari), kini 0 SOL.',
  },
  {
    addr: 'ATu8Mgp13GaGFy2CTqBKVGi3FdUX2gZUFznorkh53k7i',
    label: 'Lead PumpSwap (ATu8Mgp1)',
    role: 'MONITORED_LEAD',
    note: 'Pembelian awal HOPE ditandatangani bersama pembuat pool PumpSwap pada slot yang sama dengan CreatePool.',
  },
];

const EXCLUDED_EXTERNAL_OR_DEAD = new Set([
  'cocoEeheHDDSMmqdH5xJN3QN8ZQpYBQF8tBtTeNtkg4', // External 0.0001 SOL Slot-0 MEV/dust bot (not funded by syndicate Dev)
  '24tyPZ6UYfgcqH4z6x7cZsywV2evUBPHwtcWccBJx7FH', // Dead 0-tx legacy wallet
  'dE6UV4r1dMejnYpGJofWmTkWN1W1uYkY6YcXWbWDLLF', // Dead 0-tx legacy wallet
]);

const SEED_CORE_BUNDLERS = [
  { addr: '7fCCsPR2CosxZSwiSUnrzYzFmMXQ5ShoMLy2nSJ1ep8s', label: 'Core Bundler (7fCCsP)', tier: 'CORE' },
  { addr: '5DcL9VWvThWx1HwmXQAYi4ivxuVan6MsishGpQt9guWZ', label: 'Core Bundler (5DcL9V)', tier: 'CORE' },
  { addr: '81AqHk7VWuNoPFRMhUf95hhE6WgFeQ5vfFZRJYfXLybF', label: 'Core Bundler (81AqHk)', tier: 'CORE' },
  { addr: '9ibxSSLWR4Eiz2qJqnB6Wf31jcrC4q1uBUoKZbYDxaya', label: 'Core Bundler (9ibxSS)', tier: 'CORE' },
  { addr: 'c2WV4hAQ5f2teNEkbfNbW1ARou4Mg3pBZ8SjgFWmgYQ', label: 'Core Bundler (c2WV4h)', tier: 'CORE' },
  { addr: 'Er5V34VPP3vayWiGvsbxmoXYPa7o66KMhEu2peFf241G', label: 'Core Bundler (Er5V34)', tier: 'CORE' },
  { addr: '5BwnTXH9af5SUHTdU7FMW9iJZcYHkviXcgi2hXU6kjBT', label: 'Core Bundler (5BwnTX)', tier: 'CORE' },
  { addr: '7hm4V7g2hfdmhaA2c6KLnnAoYsp8CvY8B5xYhCbNjppR', label: 'Core Bundler (7hm4V7)', tier: 'CORE' },
  { addr: 'YDukYoKDggXdnFzEi3BH1narzRewWRKiFyLRa5JHbFH', label: 'Core Bundler (YDukYo)', tier: 'CORE' },
  { addr: 'DsNKf3BiyJh8UDx4ZkTPd46iWpoczAT1pPBH9iDk8JdB', label: 'Core Bundler (DsNKf3)', tier: 'CORE' },
  { addr: '22CztCPo2JtwZVFEZpiNKM82zBbdKvf2V1wHphdAxi5s', label: 'Core Bundler (22CztC)', tier: 'CORE' },
  { addr: '3hjMEprQebmmXCq28EMxSFwC1fVYfaNtFJuJHHw6uSf5', label: 'Core Bundler (3hjMEp)', tier: 'CORE' },
  { addr: 'C997Bg42sazfChubec9hHHdZMdyU2B2EcAE3m45aivKh', label: 'Core Bundler (C997Bg)', tier: 'CORE' },
  { addr: '7SnfJexdm7tCLhuMWgaY1GyRSrFD8Nwod3J55XftLzAe', label: 'Core Bundler (7SnfJe)', tier: 'CORE' },
  { addr: '3ViyJHNUrj18cC3TqYSmzXaQm3KrssQZcLuuWKEPeDGp', label: 'Core Bundler (3ViyJH)', tier: 'CORE' },
  { addr: '6vuQJT7Psjg4JFa4V8U1SvFc8dRCkMYS6LqrugtbGh5t', label: 'Core Bundler (6vuQJT)', tier: 'CORE' },
  { addr: 'DqdfbDGHLjosiAgTPoCbFnm6Cpg4nbvHP7tQmUe5ivbh', label: 'Core Bundler (DqdfbD)', tier: 'CORE' },
  { addr: 'B4F8ShfaGPTrZAc686DBVUg1oJEcvEqSvCF337UcDT32', label: 'Core Bundler (B4F8Sh)', tier: 'CORE' },
  { addr: '3DRDih4L2NmNQkj5KtS3Jh4ttDghfVSmVQpNroK9x4oB', label: 'Core Bundler (3DRDih)', tier: 'CORE' },
  { addr: '5g1mwxRCFcB3PeBkpVRJoB1RH7fwY9ttJm4gAYJrzcf9', label: 'Core Bundler (5g1mwx)', tier: 'CORE' },
  { addr: '4nHVwiKMPfiYtp8XNUDG6kunmctFhFrzBJ6xP4JCUC4m', label: 'Core Bundler (4nHVwi)', tier: 'CORE' },
];

// Wallet CEX Deposit / Hot Wallet / Cold Wallet (JANGAN pernah dianggap Dev sindikat!)
export const KNOWN_CEX_WALLETS = new Set([
  'A77HErqtfN1hLLpvZ9pCtu66FEtM8BveoaKbbMoZ4RiR', // CEX Hot Wallet (~5,962 SOL)
  '8DfHuYFv7VQ6wgcGtVDN2vtFn5ezF52hHNtPWYcqm8hU', // CEX Cold/Hot Wallet (~440k SOL)
  '5WwzkPmveL9NRMQr2F4PzacuSsvWgFyvd5XHKwV5otr9', // CEX Deposit/Sweep (~1,021 SOL)
  'EAPUDwTgXkhVQqwB1bkE9TUhEMZwft9tEZr9q5TDbz4Y', // CEX Sweep Hop
  '7fs5cKGNPvgWmALvbHfMmqZpomTjP236JeBuNKNzTWQo', // CEX Hop
  'AHjinQ1k15DQjVmvNzZwWd2KjQd9jksKiC9tPuzi99wH', // CEX Hop
  '4jsiCdiJP6n6YLXfvDXxktgubcUytHsJxpb2XtvXAYPj', // CEX Hop
  'H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS', // Coinbase Hot Wallet
  '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9', // Binance 2
  '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', // Binance 3
  'AC5RDfQFmDS1deWZos921JfqscXdByf8BKHs5ACWjtW2', // Bybit Hot Wallet
  '5VCwKtCXgCJ6kit5FybXjvriW3xELsFDhYrPSqtJNmcD', // OKX Hot Wallet
  'u6PJ8DtQuPFnfmwHbGFULQ4u4EgjDiyYKjVEsynXq2w',  // Gate.io
]);

// ── RPC Helpers ─────────────────────────────────────────────────────────────
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function fmtWib(epochSecOrMs) {
  if (!epochSecOrMs) return '-';
  const ms = epochSecOrMs > 1e12 ? epochSecOrMs : epochSecOrMs * 1000;
  return new Date(ms + 7 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19);
}

async function rpcCall(method, params, retries = 2) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    for (const endpoint of RPC_ENDPOINTS) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12000);
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (res.status === 429) {
          lastErr = new Error(`429 from ${endpoint}`);
          continue;
        }
        const j = await res.json();
        if (j.error) {
          lastErr = new Error(`${endpoint}: ${j.error.message || JSON.stringify(j.error)}`);
          continue;
        }
        return j.result;
      } catch (err) {
        lastErr = err;
      }
    }
    await sleep(400 * (attempt + 1));
  }
  throw lastErr || new Error(`RPC failed for ${method}`);
}

async function getBalancesMap(addresses) {
  const unique = [...new Set(addresses.filter(Boolean))];
  const map = {};
  for (let i = 0; i < unique.length; i += 80) {
    const chunk = unique.slice(i, i + 80);
    const res = await rpcCall('getMultipleAccounts', [chunk, { encoding: 'base64' }]);
    const vals = res?.value || [];
    for (let j = 0; j < chunk.length; j++) {
      const lamports = vals[j]?.lamports ?? 0;
      map[chunk[j]] = +(lamports / 1e9).toFixed(4);
    }
  }
  return map;
}

async function getTxsConcurrent(sigs, conc = 4) {
  const out = new Array(sigs.length).fill(null);
  let idx = 0;
  async function worker() {
    while (idx < sigs.length) {
      const i = idx++;
      const sig = typeof sigs[i] === 'string' ? sigs[i] : sigs[i]?.signature;
      if (!sig) continue;
      try {
        out[i] = await rpcCall('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 }], 1);
      } catch {
        out[i] = null;
      }
    }
  }
  await Promise.all(Array.from({ length: conc }, worker));
  return out;
}

function extractSystemTransfers(tx) {
  if (!tx || tx.meta?.err) return [];
  const allIxs = [
    ...(tx.transaction?.message?.instructions || []),
    ...((tx.meta?.innerInstructions || []).flatMap((ii) => ii.instructions || [])),
  ];
  const out = [];
  for (const ix of allIxs) {
    if (ix.program === 'system' && ix.parsed?.type === 'transfer' && ix.parsed?.info) {
      const { source, destination, lamports } = ix.parsed.info;
      if (source && destination && lamports > 0) {
        out.push({ source, destination, sol: lamports / 1e9 });
      }
    }
  }
  return out;
}

function extractMintsFromTx(tx) {
  if (!tx || tx.meta?.err) return [];
  const balances = [...(tx.meta?.preTokenBalances || []), ...(tx.meta?.postTokenBalances || [])];
  return [...new Set(balances.map((b) => b.mint).filter((m) => m && m !== WSOL_MINT))];
}

function hasLog(tx, needle) {
  const logs = tx?.meta?.logMessages || [];
  return logs.some((l) => l.includes(needle));
}

function classifyActivity(lastBlockTimeSec, nowSec) {
  if (!lastBlockTimeSec) return 'NO_DATA';
  const ageMin = (nowSec - lastBlockTimeSec) / 60;
  if (ageMin <= 15) return 'ACTIVE_NOW';
  if (ageMin <= 45) return 'ACTIVE_RECENT';
  if (ageMin <= 240) return 'IDLE';
  return 'DORMANT';
}

function loadPreviousState() {
  try {
    if (existsSync(STATE_FILE)) {
      return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    }
  } catch {}
  return null;
}

function loadRecentHistory(limit = 96) {
  try {
    if (!existsSync(HISTORY_FILE)) return [];
    const lines = readFileSync(HISTORY_FILE, 'utf8').trim().split('\n').filter(Boolean);
    return lines.slice(-limit).map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    }).filter(Boolean);
  } catch {
    return [];
  }
}

// ── Main Hierarchy Scan ─────────────────────────────────────────────────────
export async function runHierarchyScan(reason = 'scheduled') {
  mkdirSync(DATA_DIR, { recursive: true });
  const startedAtMs = Date.now();
  const nowSec = Math.floor(startedAtMs / 1000);
  const cutoff30m = nowSec - 30 * 60;
  const cutoff2h = nowSec - 2 * 3600;
  const cutoff24h = nowSec - 24 * 3600;

  const prevState = loadPreviousState();
  const alerts = [];

  // Merge seeded + previously auto-discovered wallets
  const devMap = new Map(SEED_DEVS.map((d) => [d.addr, { ...d, discovered: false }]));
  for (const d of prevState?.devs || []) {
    if (d.addr && d.discovered && !devMap.has(d.addr) && !KNOWN_CEX_WALLETS.has(d.addr) && (!d.balanceSol || d.balanceSol < 2500) && !/Dev (?:20|22|23|25)\b/.test(d.note || '')) {
      devMap.set(d.addr, {
        addr: d.addr,
        gen: d.gen || devMap.size + 1,
        label: d.label || `Dev ${devMap.size + 1} (Auto-Discovered)`,
        note: d.note || 'Auto-discovered via Dev handoff',
        discovered: true,
      });
    }
  }

  const relayerMap = new Map(SEED_RELAYERS.map((r) => [r.addr, { ...r, discovered: false }]));
  for (const r of prevState?.relayers || []) {
    if (r.addr && !relayerMap.has(r.addr)) {
      relayerMap.set(r.addr, {
        addr: r.addr,
        label: r.label || `Relayer (${r.addr.slice(0, 8)})`,
        role: r.role || 'DISCOVERED_RELAYER',
        expectedTarget: r.expectedTarget || null,
        note: r.note || 'Auto-discovered relayer',
        discovered: true,
      });
    }
  }

  const leadMap = new Map(SEED_LEADS.map((l) => [l.addr, { ...l, discovered: false }]));
  for (const l of prevState?.leads || []) {
    if (l.addr && !leadMap.has(l.addr)) {
      leadMap.set(l.addr, {
        addr: l.addr,
        label: l.label || `Lead (${l.addr.slice(0, 8)})`,
        role: l.role || 'NEW_LEAD_CANDIDATE',
        note: l.note || 'Auto-discovered via relayer',
        discovered: true,
      });
    }
  }

  const bundlerMap = new Map(SEED_CORE_BUNDLERS.map((b) => [b.addr, { ...b, fundedByDev: null, lastFundedAt: null }]));
  for (const b of prevState?.bundlers || []) {
    if (b.addr && !EXCLUDED_EXTERNAL_OR_DEAD.has(b.addr) && !KNOWN_CEX_WALLETS.has(b.fundedByDev) && !bundlerMap.has(b.addr)) {
      bundlerMap.set(b.addr, {
        addr: b.addr,
        label: b.label || `Army 2-SOL (${b.addr.slice(0, 6)})`,
        tier: b.tier || 'BATCH_2SOL',
        fundedByDev: b.fundedByDev || null,
        lastFundedAt: b.lastFundedAt || null,
      });
    }
  }

  const handoffs = [...SEED_HANDOFFS];
  for (const h of prevState?.handoffs || []) {
    if (h.fromDev && h.toDev && !handoffs.some((x) => x.fromDev === h.fromDev && x.toDev === h.toDev)) {
      handoffs.push(h);
    }
  }

  // 1. Initial balance fetch for all Devs, Relayers, Leads
  const initialBalances = await getBalancesMap([
    ...devMap.keys(),
    ...relayerMap.keys(),
    ...leadMap.keys(),
  ]);

  // 2. Inspect Chokepoint Relayers (GWMHifiB & B7StC42h + any discovered)
  const relayerResults = [];
  const recentRelayerFlows = [];
  const leadFundingByAddr = {};

  for (const rel of relayerMap.values()) {
    const sigs = await rpcCall('getSignaturesForAddress', [rel.addr, { limit: 35 }]).catch(() => []);
    const lastBt = sigs[0]?.blockTime || null;
    const txs30m = sigs.filter((s) => s.blockTime && s.blockTime >= cutoff30m).length;
    const txs2h = sigs.filter((s) => s.blockTime && s.blockTime >= cutoff2h).length;
    const txs24h = sigs.filter((s) => s.blockTime && s.blockTime >= cutoff24h).length;

    const inspectCount = rel.role === 'LEAD_RELAYER' ? 24 : 10;
    const txs = await getTxsConcurrent(sigs.slice(0, inspectCount), 4);
    const senders = {};
    const receivers = {};
    let solFlow30m = 0;
    let solFlow2h = 0;

    for (let i = 0; i < txs.length; i++) {
      const tx = txs[i];
      if (!tx || tx.meta?.err) continue;
      const bt = tx.blockTime || sigs[i]?.blockTime || 0;
      const xfers = extractSystemTransfers(tx).filter((x) => x.sol >= 1.0);
      const inX = xfers.filter((x) => x.destination === rel.addr);
      const outX = xfers.filter((x) => x.source === rel.addr);

      for (const x of inX) {
        senders[x.source] = (senders[x.source] || 0) + 1;
      }
      for (const x of outX) {
        receivers[x.destination] = (receivers[x.destination] || 0) + 1;
        if (bt >= cutoff30m) solFlow30m += x.sol;
        if (bt >= cutoff2h) solFlow2h += x.sol;

        if (!leadFundingByAddr[x.destination]) {
          leadFundingByAddr[x.destination] = { sol30m: 0, sol2h: 0, count30m: 0, count2h: 0, lastAt: 0, lastSol: 0 };
        }
        const lf = leadFundingByAddr[x.destination];
        if (bt >= cutoff30m) { lf.sol30m += x.sol; lf.count30m++; }
        if (bt >= cutoff2h) { lf.sol2h += x.sol; lf.count2h++; }
        if (bt > lf.lastAt) { lf.lastAt = bt; lf.lastSol = x.sol; }

        if (recentRelayerFlows.length < 25) {
          recentRelayerFlows.push({
            timeSec: bt,
            timeWib: fmtWib(bt),
            relayer: rel.addr,
            relayerLabel: rel.label,
            fromDev: inX[0]?.source || 'unknown',
            toLead: x.destination,
            sol: +x.sol.toFixed(2),
            sig: sigs[i]?.signature || '',
          });
        }

        // Rotation Alert: GWMHifiB sending >= 15 SOL to a NEW recipient!
        if (rel.role === 'LEAD_RELAYER' && x.sol >= 15 && x.destination !== rel.expectedTarget) {
          alerts.push({
            severity: 'CRITICAL',
            code: 'NEW_LEAD_DETECTED',
            message: `Relayer permanen GWMHifiB mengirim ${x.sol.toFixed(2)} SOL ke alamat BARU ${x.destination} (${fmtWib(bt)})! Kemungkinan besar Lead MM baru!`,
            wallet: x.destination,
            timeWib: fmtWib(bt),
          });
          if (!leadMap.has(x.destination)) {
            leadMap.set(x.destination, {
              addr: x.destination,
              label: `🚨 NEW LEAD (${x.destination.slice(0, 8)})`,
              role: 'NEW_LEAD_CANDIDATE',
              note: `Auto-discovered via GWMHifiB (${x.sol.toFixed(2)} SOL @ ${fmtWib(bt)})`,
              discovered: true,
            });
          }
        }

        // Alert: Ex-Whale relayer B7StC42h wakes up after Nov 25 22:20 WIB!
        if (rel.addr === 'B7StC42h126Hmtkw4GoRMcaHA5ZuKawfa9fCSTV6UMSj' && bt > 1795620000 && x.sol >= 10) {
          alerts.push({
            severity: 'WARNING',
            code: 'EX_WHALE_RELAYER_WAKEUP',
            message: `Relayer Ex-Whale B7StC42h bangkit kembali! Mengirim ${x.sol.toFixed(2)} SOL ke ${x.destination} (${fmtWib(bt)})`,
            wallet: x.destination,
            timeWib: fmtWib(bt),
          });
        }
      }
    }

    relayerResults.push({
      ...rel,
      balanceSol: initialBalances[rel.addr] ?? 0,
      lastTxSec: lastBt,
      lastTxWib: fmtWib(lastBt),
      idleMinutes: lastBt ? Math.round((nowSec - lastBt) / 60) : null,
      status: classifyActivity(lastBt, nowSec),
      txs30m,
      txs2h,
      txs24h,
      solFlow30m: +solFlow30m.toFixed(2),
      solFlow2h: +solFlow2h.toFixed(2),
      topSenders: Object.entries(senders).sort((a, b) => b[1] - a[1]).slice(0, 5),
      topReceivers: Object.entries(receivers).sort((a, b) => b[1] - a[1]).slice(0, 5),
    });
  }

  recentRelayerFlows.sort((a, b) => b.timeSec - a.timeSec);

  // 3. Inspect Devs (Light sig check on older Devs, deep 60-tx check on active/latest Dev(s))
  const devList = [...devMap.values()].sort((a, b) => a.gen - b.gen);
  const highestGen = Math.max(...devList.map((d) => d.gen));
  const devResults = [];

  for (const dev of devList) {
    const bal = initialBalances[dev.addr] ?? 0;
    const isDeepCheck = dev.gen >= highestGen - 1 || bal >= 5.0;
    const sigLimit = isDeepCheck ? 65 : 5;
    const sigs = await rpcCall('getSignaturesForAddress', [dev.addr, { limit: sigLimit }]).catch(() => []);
    const lastBt = sigs[0]?.blockTime || null;
    const txs30m = sigs.filter((s) => s.blockTime && s.blockTime >= cutoff30m).length;
    const txs2h = sigs.filter((s) => s.blockTime && s.blockTime >= cutoff2h).length;

    let launches30m = 0;
    let launches2h = 0;
    let lpRemoves30m = 0;
    let lpRemoves2h = 0;
    let twoSolDistributedCount = 0;

    if (isDeepCheck && sigs.length > 0) {
      // Inspect latest 45 txs of active/recent Dev
      const inspectSigs = sigs.slice(0, 45);
      const txs = await getTxsConcurrent(inspectSigs, 4);
      const bigOutCandidates = [];

      for (let i = 0; i < txs.length; i++) {
        const tx = txs[i];
        if (!tx || tx.meta?.err) continue;
        const bt = tx.blockTime || inspectSigs[i]?.blockTime || 0;

        if (hasLog(tx, 'InitializeCustomizablePool')) {
          if (bt >= cutoff30m) launches30m++;
          if (bt >= cutoff2h) launches2h++;
        }
        if (hasLog(tx, 'RemoveAllLiquidity')) {
          if (bt >= cutoff30m) lpRemoves30m++;
          if (bt >= cutoff2h) lpRemoves2h++;
        }

        const xfers = extractSystemTransfers(tx);
        for (const x of xfers) {
          if (x.source !== dev.addr) continue;
          // 2.00 SOL volume-army batch discovery!
          if (x.sol >= 1.95 && x.sol <= 2.05) {
            twoSolDistributedCount++;
            if (!bundlerMap.has(x.destination)) {
              bundlerMap.set(x.destination, {
                addr: x.destination,
                label: `Army 2-SOL (${x.destination.slice(0, 6)})`,
                tier: 'BATCH_2SOL',
                fundedByDev: dev.addr,
                lastFundedAt: bt,
              });
            } else {
              const existing = bundlerMap.get(x.destination);
              existing.fundedByDev = dev.addr;
              if (!existing.lastFundedAt || bt > existing.lastFundedAt) existing.lastFundedAt = bt;
            }
          }
          // Check for Dev handoff (>= 100 SOL) or new Co-Lead relayer (20-65 SOL, excluding known relayers & Meteora LP)
          const isKnownRelayer = relayerMap.has(x.destination) || SEED_HANDOFFS.some((h) => h.relayer === x.destination);
          const isMeteora = METEORA_LP_DESTINATIONS.has(x.destination);
          const isPoolCreateTx = hasLog(tx, 'InitializeCustomizablePool');
          if (!isKnownRelayer && !isMeteora && !isPoolCreateTx && x.sol >= 20) {
            bigOutCandidates.push({ dest: x.destination, sol: x.sol, bt, sig: inspectSigs[i]?.signature || '' });
          }
        }
      }

      // Follow 1-hop on any large non-pool outflow (100-1500 SOL -> Dev Handoff; 20-65 SOL -> potential new Lead/Co-Lead)
      const checkedDest = new Set();
      for (const cand of bigOutCandidates) {
        if (checkedDest.has(cand.dest)) continue;
        checkedDest.add(cand.dest);
        // Ignore if destination is already a known Dev, Lead, or CEX wallet, or abnormally huge (>1500 SOL)
        if (devMap.has(cand.dest) || leadMap.has(cand.dest) || KNOWN_CEX_WALLETS.has(cand.dest) || cand.sol > 1500) continue;

        const hopSigs = await rpcCall('getSignaturesForAddress', [cand.dest, { limit: 6 }]).catch(() => []);
        // Skip CEX deposit/hot wallets exhibiting high-frequency burst (>6 tx in <=30s)
        if (hopSigs.length >= 6 && hopSigs[0]?.blockTime && hopSigs[5]?.blockTime && (hopSigs[0].blockTime - hopSigs[5].blockTime) <= 30) {
          continue;
        }
        const hopTxs = await getTxsConcurrent(hopSigs.slice(0, 4), 2);
        let finalDest = null;
        let finalSol = 0;
        for (const htx of hopTxs) {
          for (const hx of extractSystemTransfers(htx)) {
            if (hx.source === cand.dest && hx.sol >= cand.sol * 0.85) {
              finalDest = hx.destination;
              finalSol = hx.sol;
              break;
            }
          }
          if (finalDest) break;
        }

        if (cand.sol >= 100) {
          const newDevAddr = finalDest || cand.dest;
          if (!devMap.has(newDevAddr) && !KNOWN_CEX_WALLETS.has(newDevAddr) && (finalSol || cand.sol) <= 1500) {
            const newBalMap = await getBalancesMap([newDevAddr]).catch(() => ({}));
            const newBal = newBalMap[newDevAddr] ?? 0;
            // Reject exchange hot/cold wallets holding >= 2500 SOL
            if (newBal >= 2500) continue;

            const nextGen = Math.max(...[...devMap.values()].map((d) => d.gen)) + 1;
            devMap.set(newDevAddr, {
              addr: newDevAddr,
              gen: nextGen,
              label: `🚨 Dev ${nextGen} (Auto-Detected)`,
              note: `Handoff ${cand.sol.toFixed(2)} SOL dari ${dev.label} via ${cand.dest.slice(0, 8)} (${fmtWib(cand.bt)})`,
              discovered: true,
            });
            handoffs.push({
              fromDev: dev.addr,
              relayer: finalDest ? cand.dest : 'direct',
              toDev: newDevAddr,
              sol: +(finalSol || cand.sol).toFixed(2),
              timeWib: fmtWib(cand.bt),
            });
            alerts.push({
              severity: 'CRITICAL',
              code: 'DEV_ROTATION_DETECTED',
              message: `ROTASI DEV TERDETEKSI! ${dev.label} mengirim ${cand.sol.toFixed(2)} SOL -> ${finalDest ? `relayer ${cand.dest.slice(0, 8)} -> ` : ''}${newDevAddr} (${fmtWib(cand.bt)})!`,
              wallet: newDevAddr,
              timeWib: fmtWib(cand.bt),
            });
          }
        } else if (cand.sol >= 20 && cand.sol <= 65 && finalDest && !leadMap.has(finalDest)) {
          alerts.push({
            severity: 'WARNING',
            code: 'NEW_CO_LEAD_DETECTED',
            message: `${dev.label} mengirim ${cand.sol.toFixed(2)} SOL lewat relayer baru ${cand.dest.slice(0, 8)} -> ${finalDest} (${fmtWib(cand.bt)}). Kandidat Co-Lead / Whale baru!`,
            wallet: finalDest,
            timeWib: fmtWib(cand.bt),
          });
          leadMap.set(finalDest, {
            addr: finalDest,
            label: `⚠️ Candidate Lead (${finalDest.slice(0, 8)})`,
            role: 'NEW_LEAD_CANDIDATE',
            note: `Menerima ${finalSol.toFixed(2)} SOL dari ${dev.label} via ${cand.dest.slice(0, 8)} (${fmtWib(cand.bt)})`,
            discovered: true,
          });
        }
      }
    }

    devResults.push({
      ...dev,
      balanceSol: bal,
      lastTxSec: lastBt,
      lastTxWib: fmtWib(lastBt),
      idleMinutes: lastBt ? Math.round((nowSec - lastBt) / 60) : null,
      status: bal >= 10 && lastBt && (nowSec - lastBt) <= 3600 ? 'ACTIVE_DEV' : classifyActivity(lastBt, nowSec),
      txs30m,
      txs2h,
      launches30m,
      launches2h,
      lpRemoves30m,
      lpRemoves2h,
      twoSolDistributedCount,
    });
  }

  // If any brand-new Dev was just discovered during this scan, include it with its live balance
  const newlyDiscoveredDevs = [...devMap.values()].filter((d) => !devResults.some((r) => r.addr === d.addr));
  if (newlyDiscoveredDevs.length > 0) {
    const newBals = await getBalancesMap(newlyDiscoveredDevs.map((d) => d.addr));
    for (const nd of newlyDiscoveredDevs) {
      devResults.push({
        ...nd,
        balanceSol: newBals[nd.addr] ?? 0,
        lastTxSec: nowSec,
        lastTxWib: fmtWib(nowSec),
        idleMinutes: 0,
        status: 'ACTIVE_DEV',
        txs30m: 1,
        txs2h: 1,
        launches30m: 0,
        launches2h: 0,
        lpRemoves30m: 0,
        lpRemoves2h: 0,
        twoSolDistributedCount: 0,
      });
    }
  }
  devResults.sort((a, b) => a.gen - b.gen);

  // 4. Inspect Leads & Ex-Whale (plus any newly discovered Leads)
  const leadBalances = await getBalancesMap([...leadMap.keys()]);
  const leadResults = [];
  for (const lead of leadMap.values()) {
    const sigs = await rpcCall('getSignaturesForAddress', [lead.addr, { limit: 80 }]).catch(() => []);
    const lastBt = sigs[0]?.blockTime || null;
    const txs30m = sigs.filter((s) => s.blockTime && s.blockTime >= cutoff30m).length;
    const txs2h = sigs.filter((s) => s.blockTime && s.blockTime >= cutoff2h).length;

    // Sample latest 10 txs to see recent mints touched
    const recentMints = [];
    const seenMints = new Set();
    if (sigs.length > 0) {
      const sampleTxs = await getTxsConcurrent(sigs.slice(0, 10), 4);
      for (let i = 0; i < sampleTxs.length; i++) {
        const ms = extractMintsFromTx(sampleTxs[i]);
        for (const m of ms) {
          if (!seenMints.has(m)) {
            seenMints.add(m);
            recentMints.push({ mint: m, timeWib: fmtWib(sampleTxs[i]?.blockTime || sigs[i]?.blockTime) });
          }
        }
      }
    }

    const lf = leadFundingByAddr[lead.addr] || { sol30m: 0, sol2h: 0, count30m: 0, count2h: 0, lastAt: 0, lastSol: 0 };
    leadResults.push({
      ...lead,
      balanceSol: leadBalances[lead.addr] ?? 0,
      lastTxSec: lastBt,
      lastTxWib: fmtWib(lastBt),
      idleMinutes: lastBt ? Math.round((nowSec - lastBt) / 60) : null,
      status: classifyActivity(lastBt, nowSec),
      txs30m,
      txs2h,
      fundingSol30m: +lf.sol30m.toFixed(2),
      fundingSol2h: +lf.sol2h.toFixed(2),
      fundingCount30m: lf.count30m,
      fundingCount2h: lf.count2h,
      lastFundingWib: fmtWib(lf.lastAt),
      lastFundingSol: +lf.lastSol.toFixed(2),
      recentMints: recentMints.slice(0, 6),
    });
  }

  // 5. Batch-check ALL Bundler Army balances in 1-2 lightweight RPC calls!
  const bundlerEntries = [...bundlerMap.values()];
  const bundlerBalances = await getBalancesMap(bundlerEntries.map((b) => b.addr));
  const bundlerResults = bundlerEntries
    .map((b) => {
      const bal = bundlerBalances[b.addr] ?? 0;
      let status = 'DRAINED';
      if (bal >= 1.5) status = 'LOADED_2SOL';
      else if (bal >= 0.3) status = 'ACTIVE_READY';
      else if (bal >= 0.05) status = 'LOW_SOL';
      return {
        ...b,
        balanceSol: bal,
        status,
        lastFundedWib: b.lastFundedAt ? fmtWib(b.lastFundedAt) : null,
      };
    })
    .sort((a, b) => b.balanceSol - a.balanceSol);

  // Pick primary active Dev & primary active Lead
  const activeDev =
    [...devResults].reverse().find((d) => d.balanceSol >= 10) ||
    devResults[devResults.length - 1];
  const activeLead =
    leadResults.find((l) => l.role === 'ACTIVE_LEAD') || leadResults[0];
  const primaryRelayer =
    relayerResults.find((r) => r.role === 'LEAD_RELAYER') || relayerResults[0];

  const activeBundlersCount = bundlerResults.filter((b) => b.balanceSol >= 0.3).length;
  const loadedBundlersCount = bundlerResults.filter((b) => b.balanceSol >= 1.5).length;
  const totalBundlerSol = +bundlerResults.reduce((s, b) => s + b.balanceSol, 0).toFixed(2);

  // Determine overall Syndicate Shift status
  const minIdle = Math.min(
    activeDev?.idleMinutes ?? 9999,
    activeLead?.idleMinutes ?? 9999,
    primaryRelayer?.idleMinutes ?? 9999
  );
  let shiftStatus = 'OFF_SHIFT';
  if (minIdle <= 15) shiftStatus = 'ON_SHIFT_LIVE';
  else if (minIdle <= 45) shiftStatus = 'RECENTLY_ACTIVE';

  // Compare against previous 30-min snapshot for delta metrics
  const prevHistory = loadRecentHistory(1);
  const lastSnap = prevHistory[prevHistory.length - 1] || null;
  const deltaDevSol = lastSnap && lastSnap.activeDevAddr === activeDev?.addr
    ? +(activeDev.balanceSol - lastSnap.activeDevSol).toFixed(2)
    : null;
  const deltaLeadSol = lastSnap && lastSnap.activeLeadAddr === activeLead?.addr
    ? +(activeLead.balanceSol - lastSnap.activeLeadSol).toFixed(2)
    : null;

  const snapshot = {
    tsMs: startedAtMs,
    timeWib: fmtWib(startedAtMs),
    reason,
    shiftStatus,
    activeDevAddr: activeDev?.addr || '',
    activeDevLabel: activeDev?.label || '',
    activeDevSol: activeDev?.balanceSol ?? 0,
    deltaDevSol,
    activeLeadAddr: activeLead?.addr || '',
    activeLeadSol: activeLead?.balanceSol ?? 0,
    deltaLeadSol,
    leadTxs30m: activeLead?.txs30m ?? 0,
    relayerFlowSol30m: primaryRelayer?.solFlow30m ?? 0,
    relayerTxs30m: primaryRelayer?.txs30m ?? 0,
    launches30m: activeDev?.launches30m ?? 0,
    lpRemoves30m: activeDev?.lpRemoves30m ?? 0,
    bundlerTotal: bundlerResults.length,
    bundlerActiveCount: activeBundlersCount,
    bundlerLoadedCount: loadedBundlersCount,
    bundlerTotalSol: totalBundlerSol,
    alertCount: alerts.length,
    alertCodes: alerts.map((a) => a.code),
  };

  // Append snapshot to history.jsonl
  appendFileSync(HISTORY_FILE, JSON.stringify(snapshot) + '\n', 'utf8');

  const durationMs = Date.now() - startedAtMs;
  const state = {
    updatedAtMs: Date.now(),
    updatedAtWib: fmtWib(Date.now()),
    scanDurationMs: durationMs,
    scanReason: reason,
    shiftStatus,
    summary: {
      activeDev: activeDev ? {
        addr: activeDev.addr,
        label: activeDev.label,
        gen: activeDev.gen,
        balanceSol: activeDev.balanceSol,
        deltaSol: deltaDevSol,
        idleMinutes: activeDev.idleMinutes,
        launches30m: activeDev.launches30m,
        launches2h: activeDev.launches2h,
        lpRemoves30m: activeDev.lpRemoves30m,
      } : null,
      activeLead: activeLead ? {
        addr: activeLead.addr,
        label: activeLead.label,
        balanceSol: activeLead.balanceSol,
        deltaSol: deltaLeadSol,
        idleMinutes: activeLead.idleMinutes,
        txs30m: activeLead.txs30m,
        fundingSol30m: activeLead.fundingSol30m,
        fundingSol2h: activeLead.fundingSol2h,
      } : null,
      primaryRelayer: primaryRelayer ? {
        addr: primaryRelayer.addr,
        label: primaryRelayer.label,
        solFlow30m: primaryRelayer.solFlow30m,
        solFlow2h: primaryRelayer.solFlow2h,
        txs30m: primaryRelayer.txs30m,
        idleMinutes: primaryRelayer.idleMinutes,
      } : null,
      bundlers: {
        totalTracked: bundlerResults.length,
        activeReadyCount: activeBundlersCount,
        loaded2SolCount: loadedBundlersCount,
        totalSol: totalBundlerSol,
      },
    },
    alerts,
    devs: devResults,
    handoffs,
    relayers: relayerResults,
    leads: leadResults,
    bundlers: bundlerResults,
    recentRelayerFlows: recentRelayerFlows.slice(0, 20),
    latestSnapshot: snapshot,
  };

  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
  return state;
}

// Allow direct CLI execution: `node scripts/syndicate-hierarchy-scanner.mjs`
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  runHierarchyScan('cli')
    .then((s) => {
      console.log(`✅ Hierarchy scan done in ${s.scanDurationMs}ms | Shift: ${s.shiftStatus}`);
      console.log(`   Active Dev : ${s.summary.activeDev?.label} (${s.summary.activeDev?.addr.slice(0, 8)}) | ${s.summary.activeDev?.balanceSol} SOL | launches30m=${s.summary.activeDev?.launches30m}`);
      console.log(`   Active Lead: ${s.summary.activeLead?.label} | ${s.summary.activeLead?.balanceSol} SOL | txs30m=${s.summary.activeLead?.txs30m} | funding30m=${s.summary.activeLead?.fundingSol30m} SOL`);
      console.log(`   Relayer    : GWMHifiB | flow30m=${s.summary.primaryRelayer?.solFlow30m} SOL | flow2h=${s.summary.primaryRelayer?.solFlow2h} SOL`);
      console.log(`   Bundlers   : ${s.summary.bundlers.activeReadyCount}/${s.summary.bundlers.totalTracked} ready (>=0.3 SOL) | loaded(>=1.5 SOL)=${s.summary.bundlers.loaded2SolCount} | total=${s.summary.bundlers.totalSol} SOL`);
      console.log(`   Alerts     : ${s.alerts.length}`);
    })
    .catch((err) => {
      console.error('❌ Hierarchy scan failed:', err);
      process.exit(1);
    });
}
