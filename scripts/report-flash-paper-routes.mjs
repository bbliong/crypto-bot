import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const dataDir = process.argv[2] || 'data/follower-flash';
function events(file) {
  try {
    return readFileSync(join(dataDir, file), 'utf8').split('\n').filter(Boolean).flatMap(line => {
      try { return [JSON.parse(line)]; } catch { return []; }
    });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}
const waits = events('adaptive-entry-waits.jsonl').filter(event => event.routeAuditVersion === 1);
const rows = new Map();
for (const event of waits) {
  const row = rows.get(event.id) || { id: event.id, mint: event.mint, symbol: event.symbol, signalAtMs: event.rulesPassedAtMs };
  if (event.phase === 'READY') row.ready = event;
  if (['ENTERED', 'CANCELLED'].includes(event.phase)) row.gmgn = event;
  rows.set(event.id, row);
}
for (const event of events('adaptive-paper-comparison.jsonl')) {
  const row = rows.get(event.id);
  if (row) row[event.phase] = event;
}
const cohort = [...rows.values()].sort((a, b) => a.signalAtMs - b.signalAtMs);
const counts = values => values.reduce((result, value) => {
  result[value] = (result[value] || 0) + 1;
  return result;
}, Object.create(null));
const latency = values => {
  const ordered = values.filter(Number.isFinite).sort((a, b) => a - b);
  const quantile = q => ordered.length ? ordered[Math.ceil(q * ordered.length) - 1] : null;
  return { count: ordered.length, medianMs: quantile(.5), p90Ms: quantile(.9) };
};
const pairedBuy = cohort.filter(row => row.gmgn?.phase === 'ENTERED' && row.DIRECT_BUY_QUOTED &&
  row.gmgn.lastQuoteRoute?.pools?.length === 1 && row.gmgn.lastQuoteRoute.pools[0] === row.DIRECT_BUY_QUOTED.pool);
const pairedExit = pairedBuy.filter(row => Number.isFinite(row.GMGN_EXIT?.netUsd) && Number.isFinite(row.DIRECT_EXIT?.netUsd));
const pairedRecovery = cohort.filter(row => Number.isFinite(row.RECOVERY_EXIT?.netUsd) && Number.isFinite(row.DIRECT_EXIT?.netUsd));
const dollars = (group, key, metric = 'netUsd') => {
  const values = group.map(row => row[key][metric]).filter(Number.isFinite);
  return values.length ? Number(values.reduce((sum, value) => sum + value, 0).toFixed(3)) : null;
};
console.log(JSON.stringify({
  signals: cohort.length, target: 30, ready: cohort.filter(row => row.ready).length,
  fromMs: cohort.at(0)?.signalAtMs, toMs: cohort.at(-1)?.signalAtMs,
  gmgn: {
    outcomes: counts(cohort.map(row => row.gmgn?.phase === 'CANCELLED' ? row.gmgn.reason : row.gmgn?.phase || 'PENDING')),
    afterReadyToValidQuote: latency(cohort.map(row => row.gmgn?.firstValidQuoteAtMs - row.ready?.recordedAtMs)),
    initialRequestToValidQuote: latency(cohort.map(row => row.gmgn?.firstValidQuoteAtMs - row.gmgn?.firstQuoteRequestedAtMs)),
    exitQuoteStatus: counts(cohort.flatMap(row => row.GMGN_EXIT ? [row.GMGN_EXIT.quoteStatus] : [])),
  },
  direct: {
    quotedBuy: cohort.filter(row => row.DIRECT_BUY_QUOTED).length,
    unavailableBuy: counts(cohort.flatMap(row => row.DIRECT_BUY_UNAVAILABLE ? [row.DIRECT_BUY_UNAVAILABLE.reason] : [])),
    quoteLatency: latency(cohort.map(row => row.DIRECT_BUY_QUOTED?.quoteLatencyMs)),
    exitReasons: counts(cohort.flatMap(row => row.DIRECT_EXIT ? [row.DIRECT_EXIT.reason] : [])),
  },
  pairedSamePoolBuy: {
    count: pairedBuy.length,
    directEarlier: pairedBuy.filter(row => row.DIRECT_BUY_QUOTED.entryAtMs < row.gmgn.enteredAtMs).length,
    directCheaper: pairedBuy.filter(row => row.DIRECT_BUY_QUOTED.entryPriceUsd < row.gmgn.lastQuotePriceUsd).length,
  },
  pairedSamePoolNet: {
    count: pairedExit.length,
    gmgnNetUsd: dollars(pairedExit, 'GMGN_EXIT'), directNetUsd: dollars(pairedExit, 'DIRECT_EXIT'),
    gmgnStressNetUsd: dollars(pairedExit, 'GMGN_EXIT', 'netUsdSlippageStress'),
    directStressNetUsd: dollars(pairedExit, 'DIRECT_EXIT', 'netUsdSlippageStress'),
  },
  pairedRecoveryNet: {
    count: pairedRecovery.length,
    recoveryTargetsTriggered: pairedRecovery.filter(row => row.RECOVERY_EXIT.reason === 'PRE_DUMP_RECOVERY').length,
    withCapNetUsd: dollars(pairedRecovery, 'RECOVERY_EXIT'), standardNetUsd: dollars(pairedRecovery, 'DIRECT_EXIT'),
  },
}, null, 2));
