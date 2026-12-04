import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PROFIT_LOCK_ARM, RECOVERY_EXIT_POLICY, TRIAL_STAKE_USD,
  confirmedRecoverySellDecision, isNoLiquidity,
} from './flash-recovery-quote-trial.mjs';

const dataDir = process.argv[2] ?? 'data/follower-flash';
const output = process.argv[3] ?? join(dataDir, 'recovery-exit-backtest.json');
const cutoff = Date.now();
const rows = [];
const files = [];
for (const type of ['recovery-quote-trials', 'reentry-quote-trials']) {
  const directory = join(dataDir, type);
  if (!existsSync(directory)) continue;
  for (const trial of readdirSync(directory)) {
    const file = join(directory, trial, 'events.jsonl');
    if (existsSync(file)) files.push(file);
  }
}

function readEvents(file) {
  return readFileSync(file, 'utf8').split('\n').flatMap(line => {
    try {
      const event = JSON.parse(line);
      return event.at <= cutoff ? [event] : [];
    } catch { return []; }
  }).sort((a, b) => a.at - b.at);
}

function sameOrder(a, b) {
  return a.mint === b.mint && a.at === b.at && a.tokenRaw === b.tokenRaw &&
    a.inLamports === b.inLamports && a.decimals === b.decimals;
}

function replay(entry, quotes) {
  const position = { ...entry, takeProfitPercent: 25, exitPolicy: RECOVERY_EXIT_POLICY };
  let noRoute = 0;
  let nextQuoteAt = entry.at;
  let confirmationLagMs = null;
  for (const quote of quotes) {
    if (quote.quoteAt < nextQuoteAt) continue;
    noRoute = isNoLiquidity({ status: quote.httpStatus, apiCode: quote.apiCode,
      ok: quote.route?.usable, error: quote.route?.error }) ? noRoute + 1 : 0;
    if (noRoute >= 2) return { at: quote.quoteAt, reason: 'NO_SELL_ROUTE_2X', pnlPercent: -100, confirmationLagMs };
    if (!quote.route?.usable || !quote.route.outAmount) continue;
    if (position.slConfirmation) confirmationLagMs = quote.quoteAt - position.slConfirmation.at;
    const decision = confirmedRecoverySellDecision(position, quote.route.outAmount, quote.quoteAt);
    if (decision.reason) return { at: quote.quoteAt, reason: decision.reason, pnlPercent: decision.pnlPercent, confirmationLagMs };
    position.slConfirmation = decision.slConfirmation;
    nextQuoteAt = decision.nextSellAt ?? quote.quoteAt + 1;
  }
  return { reason: position.slConfirmation ? 'MISSING_SECOND_SELL_QUOTE' : 'MISSING_EXIT_QUOTE',
    pending: position.slConfirmation ?? null };
}

for (const file of files) {
  const events = readEvents(file);
  const entries = events.filter(event => event.phase === 'PAPER_ENTRY');
  for (const entry of entries.filter(event => event.arm === 'QUOTE_CAP_10')) {
    const sameNameEntry = entries.find(other => other.arm === PROFIT_LOCK_ARM && sameOrder(entry, other));
    const controlEntry = sameNameEntry ?? entry;
    const oldExit = events.find(event => event.phase === 'PAPER_EXIT' && event.mint === entry.mint &&
      event.arm === controlEntry.arm && event.at >= entry.at);
    if (!oldExit) continue;
    const sharedArms = new Set(entries.filter(other => sameOrder(entry, other)).map(other => other.arm));
    const seen = new Set();
    const quotes = events.filter(event => {
      if (event.phase !== 'SELL_QUOTE' || event.mint !== entry.mint || event.quoteAt < entry.at || !sharedArms.has(event.arm)) return false;
      const key = event.quoteAt + ':' + event.route?.outAmount + ':' + event.route?.error;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).sort((a, b) => a.quoteAt - b.quoteAt);
    const result = replay(entry, quotes);
    if (result.at) {
      const loss = result.reason === 'NO_SELL_ROUTE_2X';
      const solUsd = TRIAL_STAKE_USD / (Number(entry.inLamports) / 1e9);
      result.grossUsd = TRIAL_STAKE_USD * result.pnlPercent / 100;
      result.feeUsd = (loss ? 1 : 2) * entry.feeSol * solUsd + TRIAL_STAKE_USD * (loss ? 0.01 : 0.02);
      result.netUsd = result.grossUsd - result.feeUsd;
    }
    rows.push({ file, mint: entry.mint, symbol: entry.symbol, entryAt: entry.at,
      previousSameNameRug: Boolean(sameNameEntry), originalArm: controlEntry.arm,
      sellQuotes: quotes.length,
      original: { at: oldExit.at, reason: oldExit.reason, pnlPercent: oldExit.pnlPercent,
        grossUsd: oldExit.grossUsd, feeUsd: oldExit.feeUsd, netUsd: oldExit.netUsd },
      replay: result });
  }
}

function totals(exits) {
  return { positions: exits.length, takeProfits: exits.filter(x => x.reason.startsWith('TAKE_PROFIT_')).length,
    stopLosses: exits.filter(x => x.reason.startsWith('STOP_LOSS_')).length,
    noRoute: exits.filter(x => x.reason === 'NO_SELL_ROUTE_2X').length,
    grossUsd: exits.reduce((sum, x) => sum + x.grossUsd, 0),
    netUsd: exits.reduce((sum, x) => sum + x.netUsd, 0) };
}
const comparable = rows.filter(row => row.replay.at);
const report = {
  cutoff, files, stakeUsd: TRIAL_STAKE_USD, policy: RECOVERY_EXIT_POLICY,
  scope: 'Only recorded recovery-50 paper entries accepted with the 10% quote cap. Same-name controls use their recorded TP50/profit-lock arm when available.',
  limitations: [
    'Uses recorded SELL quotes for the same token quantity and entry cost. Positions missing a later SELL quote are unresolved.',
    'Replays at the observed quote times. Confirmation can be later than 2500ms because historical polling was slower.',
    'Fees use the existing paper estimate. Main Adaptive trades and BUY price proxies are excluded.',
  ],
  completedControls: totals(rows.map(row => row.original)),
  comparable: { before: totals(comparable.map(row => row.original)), after: totals(comparable.map(row => row.replay)) },
  unresolved: rows.filter(row => !row.replay.at).map(row => ({ mint: row.mint, symbol: row.symbol, reason: row.replay.reason })),
  rows,
};
writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ output, completedControls: report.completedControls, comparable: report.comparable, unresolved: report.unresolved }, null, 2));
