#!/usr/bin/env node
// Read-only audit: correlate recorded LP/rug exits with historical router logs.
// Writes research artifacts only; never requests quotes or changes trading state.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { storedFlashTrades } from './flash-adaptive-guards.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const dir = join(root, 'data/follower-flash');
const output = process.argv[2];
if (!output) throw Error('Usage: node scripts/audit-flash-exit-routes.mjs <output-directory>');
const ledgerRaw = readFileSync(join(dir, 'trades.jsonl'), 'utf8');
const logRaw = readFileSync(join(dir, 'activity.log'), 'utf8');
const current = ledgerRaw.trim().split('\n').filter(Boolean).map(JSON.parse);
const all = storedFlashTrades(dir);
const key = t => [t.laneId, t.mint, t.entryTime].join(':');
const currentKeys = new Set(current.map(key));
const wib = ms => new Date(ms + 7 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
const relevant = t => /RUG|LP_REMOVE|LP_DEAD|DEV_EARLY_REMOVE|SELL_FAILED/i.test(t.exitReason || '') && !/^POST_RUG_CAP_/.test(t.exitReason || '');

// activity.log has time-only prefixes. Anchor dates to explicit promotion dates,
// then reconstruct midnight rollovers in both directions and verify all anchors.
const log = logRaw.split('\n').flatMap((text, index) => {
  const clock = text.match(/^\[(\d{2})\.(\d{2})\.(\d{2})\]/);
  if (!clock) return [];
  return [{ text, line: index + 1, sec: Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]),
    date: text.match(/\|\s*(20\d\d-\d\d-\d\d) \d\d:\d\d:\d\d\s*$/)?.[1] }];
});
const anchor = log.findIndex(l => l.date);
if (anchor < 0) throw Error('No dated log anchor available');
const dayMs = date => Date.parse(date + 'T00:00:00+07:00');
const anchorDay = dayMs(log[anchor].date);
let day = anchorDay;
for (let i = anchor; i < log.length; i++) {
  if (i > anchor && log[i].sec < log[i - 1].sec - 43200) day += 86400000;
  log[i].ms = day + log[i].sec * 1000;
}
day = anchorDay;
for (let i = anchor - 1; i >= 0; i--) {
  if (log[i].sec > log[i + 1].sec + 43200) day -= 86400000;
  log[i].ms = day + log[i].sec * 1000;
}
for (const line of log.filter(l => l.date)) {
  if (wib(line.ms).slice(0, 10) !== line.date) throw Error('Log date anchor mismatch at line ' + line.line);
}
const closes = log.flatMap((line, index) => {
  const m = line.text.match(/\[.*Lane ([1-5]):.* CLOSED\] (.*?) \| Reason: (.*?) \| Durasi: (\d+)s \| PnL: ([+-]?[\d.]+)%/);
  return m ? [{ ...line, index, laneId: 'lane' + m[1], symbol: m[2], reason: m[3], duration: Number(m[4]), pnl: Number(m[5]) }] : [];
});

const rows = all.filter(relevant).map(trade => {
  const matches = closes.filter(c => c.laneId === trade.laneId && c.reason === trade.exitReason &&
    c.duration === Number(trade.elapsedSeconds) && Math.abs(c.pnl - Number(trade.pnlPercent)) <= 0.051 &&
    c.ms >= trade.exitTime - 2000 && c.ms <= trade.exitTime + 60000);
  const close = matches.length === 1 ? matches[0] : null;
  // Restrict quote matching to this exit request's time window and, for success,
  // require the logged quote price to match the ledger's exit price as well.
  const nearby = close ? log.slice(Math.max(0, close.index - 50), close.index)
    .filter(l => l.ms >= trade.exitTime - 1000 && close.ms - l.ms <= 60000) : [];
  const success = nearby.flatMap(l => {
    const m = l.text.match(/\[EXIT SWAP ROUTE\].*?: ([\d.]+) SOL \(\$([\d.]+)\) \| Price: \$([\d.]+) \| Latency: (\d+)ms/);
    if (!m || Math.abs(Number(m[3]) - Number(trade.exitPriceUsd)) > 0.0000000051) return [];
    return [{ line: l.line, text: l.text, solOutRounded: Number(m[1]), usdOutRounded: Number(m[2]), priceUsdRounded: Number(m[3]), latencyMs: Number(m[4]) }];
  });
  const rejected = nearby.filter(l => l.text.includes('[EXIT SWAP ROUTE RUGPULL]'));
  const fallback = nearby.filter(l => /\[EXIT SWAP ROUTE (WARNING|ERROR)\]/.test(l.text));
  const terminal = Number(trade.pnlPercent) <= -99 || Number(trade.exitPriceUsd) === 0;
  let evidence = 'UNVERIFIED_HISTORICAL_RECORD';
  let routeEvidence = [];
  if (success.length && !terminal) { evidence = 'SELL_QUOTE_RETURNED'; routeEvidence = success; }
  else if (/^RUGPULL_/.test(trade.exitReason) && rejected.length && terminal) {
    evidence = 'ROUTER_REJECTED_LIQUIDITY';
    routeEvidence = rejected.map(l => ({ line: l.line, text: l.text }));
  } else if (fallback.length && !terminal) {
    evidence = 'LAST_PRICE_FALLBACK'; routeEvidence = fallback.map(l => ({ line: l.line, text: l.text }));
  } else if (trade.exitReason === 'DEV_EARLY_REMOVE') evidence = 'EARLY_REMOVE_REASON_NO_QUOTE_EVIDENCE';
  else if (trade.exitReason === 'RUG_NO_ROUTE (EX-OVERRIDE)') evidence = 'HISTORICAL_RELABEL_NO_RAW_QUOTE';
  else if (/^RUGPULL_/.test(trade.exitReason)) evidence = 'LEDGER_REJECTION_REASON_NO_MATCHED_LOG';
  const removal = nearby.filter(l => l.text.includes('[EMERGENCY LP REMOVE]') && l.text.includes(trade.symbol || close?.symbol || ''));
  return {
    key: key(trade), currentLedger: currentKeys.has(key(trade)), laneId: trade.laneId,
    mint: trade.mint, symbol: trade.symbol, tokenName: trade.tokenName,
    entryWib: wib(trade.entryTime), exitWib: wib(trade.exitTime),
    reason: trade.exitReason, pnlPercent: trade.pnlPercent, stakeUsd: trade.stakeUsd,
    exitPriceUsd: trade.exitPriceUsd, isRealTrade: !!trade.isRealTrade, terminal,
    evidence, closeLogLine: close?.line || null, routeEvidence,
    removalEvidence: removal.map(l => ({ line: l.line, text: l.text })),
  };
});
function summarize(trades, selected) {
  const buckets = {};
  for (const row of selected) {
    const b = buckets[row.evidence] ||= { trades: 0, tokens: new Set(), wins: 0, losses: 0, terminal: 0, real: 0 };
    b.trades++; b.tokens.add(row.mint);
    if (row.pnlPercent > 0) b.wins++;
    if (row.pnlPercent < 0) b.losses++;
    if (row.terminal) b.terminal++;
    if (row.isRealTrade) b.real++;
  }
  return { totalTrades: trades.length, totalTokens: new Set(trades.map(t => t.mint)).size,
    firstEntryWib: wib(Math.min(...trades.map(t => t.entryTime))), lastExitWib: wib(Math.max(...trades.map(t => t.exitTime))),
    auditedExits: selected.length,
    buckets: Object.fromEntries(Object.entries(buckets).map(([k, b]) => [k, { ...b, tokens: b.tokens.size }])) };
}
const scopes = {
  current: summarize(current, rows.filter(r => r.currentLedger)),
  currentAdaptive: summarize(current.filter(t => t.laneId === 'lane5'), rows.filter(r => r.currentLedger && r.laneId === 'lane5')),
  allSaved: summarize(all, rows),
  allSavedAdaptive: summarize(all.filter(t => t.laneId === 'lane5'), rows.filter(r => r.laneId === 'lane5')),
};
const report = { checkedAtWib: wib(Date.now()),
  ledgerSha256: createHash('sha256').update(ledgerRaw).digest('hex'),
  logSha256: createHash('sha256').update(logRaw).digest('hex'),
  logCoverage: { fromWib: wib(log[0].ms), toWib: wib(log.at(-1).ms), datedAnchorsVerified: log.filter(l => l.date).length },
  scopes,
  limitations: [
    'A returned sell quote is evidence of a route response at request time, not a submitted or confirmed sell transaction.',
    'Router liquidity rejection includes little pool hit and similar messages; it does not prove the entire on-chain pool balance was zero.',
    'Quote logs omit mint and lane. Correlation uses one matching close, exit time, duration, PnL, and matching exit price for successful quotes. Concurrent rejection log windows can overlap.',
    'Raw quote payload, quote slot and pool reserves were not archived here; successful quotes cannot determine whether an LP removal was partial, affected another pool, or had not yet reached router state.',
    'Historical reason fields without matching logs are kept unverified; forced early-remove and old relabels do not establish that a quote was requested.',
    'POST_RUG_CAP exits are protective timeouts and are excluded from liquidity/rug incident totals.',
    'All-saved history uses storedFlashTrades priority and mint/lane/entryTime deduplication. Current ledger can contain a subset of archived trades.',
    'No trading code, policy, guard state, historical ledger or service was changed.',
  ], rows };
mkdirSync(output, { recursive: true });
writeFileSync(join(output, 'audit.json'), JSON.stringify(report, null, 2) + '\n');
const columns = ['currentLedger', 'laneId', 'symbol', 'tokenName', 'mint', 'exitWib', 'reason', 'pnlPercent', 'isRealTrade', 'evidence', 'closeLogLine'];
const csv = v => '"' + String(v ?? '').replaceAll('"', '""') + '"';
writeFileSync(join(output, 'trades.csv'), columns.join(',') + '\n' + rows.map(r => columns.map(k => csv(r[k])).join(',')).join('\n') + '\n');
console.log(JSON.stringify({ scopes, logCoverage: report.logCoverage,
  currentEmergency: rows.filter(r => r.currentLedger && r.reason === 'EMERGENCY_LP_REMOVE') }, null, 2));
