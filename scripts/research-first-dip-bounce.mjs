// Offline analysis of saved GMGN candles. Does not change trading rules or orders.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export function closes(raw) {
  return raw.filter(p => Number.isFinite(Number(p.time)) && Number(p.close) > 0)
    .map(p => ({ time: Number(p.time) + 1000, price: Number(p.close) }))
    .sort((a, b) => a.time - b.time);
}

// Freeze the already observed peak at the first qualifying decline. A new
// running low is known only as it arrives; never buy at the hindsight minimum.
export function firstDipBounce(points, { drop = .10, bounce = .05, scanSeconds = 60, bounceSeconds = 60 } = {}) {
  if (points.length < 2) return { status: 'INSUFFICIENT_CANDLES' };
  let base = points[0], dip = null, low = null;
  for (const q of points.slice(1)) {
    if (!dip) {
      if (q.time - points[0].time > scanSeconds * 1000) break;
      if (q.price > base.price) base = q;
      if (q.price <= base.price * (1 - drop)) { dip = q; low = q; }
    } else {
      if (q.time - dip.time > bounceSeconds * 1000) break;
      if (q.price < low.price) low = q;
      if (low.price <= base.price * .05) return { status: 'COLLAPSE_BEFORE_BOUNCE', base, dip, low };
      if (q.time > low.time && q.price >= low.price * (1 + bounce)) {
        return { status: 'BOUNCE', base, dip, low, bounce: q,
          dropPct: (1 - low.price / base.price) * 100,
          dropAfterBaseSec: (low.time - base.time) / 1000,
          lowToBounceSec: (q.time - low.time) / 1000,
          startToBounceSec: (q.time - points[0].time) / 1000 };
      }
    }
  }
  return { status: dip ? 'DROP_WITHOUT_CONFIRMED_BOUNCE' : 'NO_EARLY_DROP', base, dip, low };
}

// Candle fills are only price proxies. No intrabar high/low ordering, forward
// interpolation, or assumption of a fill at an unseen bottom is permitted.
export function replayBounce(points, pattern, { waitSeconds = 0, latencySeconds = 2,
  targetRatio = .90, maxEntryRatio = .85, stopLoss = -.20, timeoutSeconds = 60,
  maxFillGapSeconds = 15, stakeUsd = .5, gasUsd = .03, slip = .01 } = {}) {
  if (pattern.status !== 'BOUNCE') return { status: 'NO_SIGNAL' };
  const { base, bounce } = pattern;
  if (bounce.price >= base.price * maxEntryRatio) return { status: 'SKIP_TOO_NEAR_BASE' };
  const requestTime = bounce.time + (waitSeconds + latencySeconds) * 1000;
  const buy = points.find(p => p.time >= requestTime);
  if (!buy || buy.time - requestTime > maxFillGapSeconds * 1000) return { status: 'UNKNOWN_BUY_QUOTE' };
  if (buy.price >= base.price * maxEntryRatio) return { status: 'SKIP_RECOVERED_DURING_WAIT' };
  // Tiny residual-pool prints cannot establish a buy on the original pool.
  if (buy.price <= base.price * .05) return { status: 'UNKNOWN_COLLAPSED_BEFORE_BUY' };
  const buyPrice = buy.price * (1 + slip);
  const deadline = buy.time + timeoutSeconds * 1000;
  let trigger;
  let reason;
  for (const p of points) {
    if (p.time <= buy.time) continue;
    if (p.time >= deadline) { reason = 'TIMEOUT'; trigger = { time: deadline }; break; }
    if (p.price >= base.price * targetRatio) { reason = 'TARGET'; trigger = p; break; }
    if (p.price <= buyPrice * (1 + stopLoss)) { reason = 'SL'; trigger = p; break; }
  }
  if (!trigger) return { status: 'UNKNOWN_EXIT_HISTORY', buyTime: buy.time };
  const sellTime = trigger.time + latencySeconds * 1000;
  const sell = points.find(p => p.time >= sellTime);
  if (!sell || sell.time - sellTime > maxFillGapSeconds * 1000) return { status: 'UNKNOWN_SELL_QUOTE', buyTime: buy.time, reason };
  const grossPct = (sell.price * (1 - slip) / buyPrice - 1) * 100;
  const feeUsd = stakeUsd * .02 + gasUsd * 2;
  return { status: 'SIMULATED', reason, buyTime: buy.time, sellTime: sell.time,
    buyBasePct: buy.price / base.price * 100, sellBasePct: sell.price / base.price * 100,
    grossPct, feeUsd, netUsd: stakeUsd * grossPct / 100 - feeUsd,
    netPct: grossPct - feeUsd / stakeUsd * 100,
    heldSeconds: (sell.time - buy.time) / 1000 };
}

export function analyze(root) {
  const M = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json')));
  const rows = [];
  for (const t of M.tokens) {
    const file = path.join(root, 'candles', t.mint + '.json');
    const cache = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : {};
    const points = closes(cache.body?.data?.list || []).filter(p => p.time <= M.asOfMs);
    const pattern = firstDipBounce(points);
    const strict = firstDipBounce(points, { drop: .20 });
    const p = pattern;
    const after = p.status === 'BOUNCE' ? points.filter(q => q.time >= p.bounce.time && q.time <= p.bounce.time + 120_000) : [];
    // End the first bounce when it falls below its established low by 20%.
    const end = after.findIndex(q => q.price < p.low?.price * .8);
    const cycle = end >= 0 ? after.slice(0, end) : after;
    const peak = cycle.length ? Math.max(...cycle.map(q => q.price)) : null;
    const recovery90 = cycle.find(q => q.price >= p.base.price * .9);
    const recovery100 = cycle.find(q => q.price >= p.base.price);
    const laterCollapse = p.status === 'BOUNCE' ? points.find(q => q.time > p.bounce.time && q.price <= p.base.price * .05) : null;
    const ratioRefs = t.trades.filter(x => x.stakeUsd > 0 && x.stakeSol > 0).map(x => x.stakeUsd / x.stakeSol);
    const gasUsd = .000225 * (ratioRefs.length ? ratioRefs.sort((a, b) => a - b)[ratioRefs.length >> 1] : 140);
    const row = { mint: t.mint, symbol: t.symbol, firstSeenAtMs: t.firstSeenAtMs, poolCreatedAtMs: t.poolCreatedAtMs,
      candleCount: points.length, firstCandleAtMs: points[0]?.time, lastCandleAtMs: points.at(-1)?.time,
      missingEarlySeconds: t.poolCreatedAtMs && points.length ? Math.max(0, (points[0].time - t.poolCreatedAtMs) / 1000 - 1) : null,
      pool: cache.body?.data?._debug_tpool, candleStatus: cache.status,
      traded: t.trades.length > 0, recordedRug: t.trades.some(x => x.pnlPercent <= -99),
      estimatedGasUsd: gasUsd,
      pattern: p, firstBouncePeakBasePct: peak ? peak / p.base.price * 100 : null,
      reached90: Boolean(recovery90), reached100: Boolean(recovery100),
      laterChartCollapse: Boolean(laterCollapse), laterChartCollapseAtMs: laterCollapse?.time,
      lowTo90Sec: recovery90 ? (recovery90.time - p.low.time) / 1000 : null,
      strictPattern: strict,
      scenarios: Object.fromEntries([0, 10].map(waitSeconds => [String(waitSeconds),
        replayBounce(points, strict, { waitSeconds, gasUsd })])),
    };
    rows.push(row);
  }
  const statusCounts = key => Object.fromEntries(rows.reduce((m, r) => m.set(r[key].status, (m.get(r[key].status) || 0) + 1), new Map()));
  const matches = rows.filter(r => r.pattern.status === 'BOUNCE');
  const summarize = (wait, earlyOnly = false) => {
    const cases = rows.filter(r => !earlyOnly || r.missingEarlySeconds !== null && r.missingEarlySeconds <= 10).map(r => ({ row: r, sim: r.scenarios[wait] }));
    const simulated = cases.filter(c => c.sim.status === 'SIMULATED');
    const unknown = cases.filter(c => c.sim.status.startsWith('UNKNOWN'));
    const unknownLossUsd = unknown.reduce((sum, c) => sum + .5 * 1.01 + c.row.estimatedGasUsd, 0);
    return { statuses: Object.fromEntries(cases.reduce((m, c) => m.set(c.sim.status, (m.get(c.sim.status) || 0) + 1), new Map())),
      simulated: simulated.length, netWins: simulated.filter(c => c.sim.netUsd > 0).length,
      netLosses: simulated.filter(c => c.sim.netUsd <= 0).length,
      targetExits: simulated.filter(c => c.sim.reason === 'TARGET').length,
      netUsd: simulated.reduce((s, c) => s + c.sim.netUsd, 0),
      feeUsd: simulated.reduce((s, c) => s + c.sim.feeUsd, 0),
      unknown: unknown.length,
      conservativeUnknownLossNetUsd: simulated.reduce((s, c) => s + c.sim.netUsd, 0) - unknownLossUsd };
  };
  const median = values => { const a = values.sort((a, b) => a - b); return a.length ? (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2 : null; };
  const summary = { fromMs: M.fromMs, asOfMs: M.asOfMs, tokens: rows.length,
    fetchedCandles: rows.filter(r => r.candleCount).length,
    completeEarlyCandles: rows.filter(r => r.missingEarlySeconds !== null && r.missingEarlySeconds <= 10).length,
    patternStatuses: statusCounts('pattern'), strictPatternStatuses: statusCounts('strictPattern'),
    matches: matches.length, reached90: matches.filter(r => r.reached90).length,
    matchesWithEarlyCoverage: matches.filter(r => r.missingEarlySeconds !== null && r.missingEarlySeconds <= 10).length,
    reached100: matches.filter(r => r.reached100).length,
    rugAmongMatches: matches.filter(r => r.recordedRug).length,
    laterChartCollapseAmongMatches: matches.filter(r => r.laterChartCollapse).length,
    medianLowToBounceSec: median(matches.map(r => r.pattern.lowToBounceSec)),
    medianLowTo90Sec: median(matches.filter(r => r.reached90).map(r => r.lowTo90Sec)),
    earlyCoverageMatches: { count: matches.filter(r => r.missingEarlySeconds !== null && r.missingEarlySeconds <= 10).length,
      reached90: matches.filter(r => r.missingEarlySeconds !== null && r.missingEarlySeconds <= 10 && r.reached90).length,
      reached100: matches.filter(r => r.missingEarlySeconds !== null && r.missingEarlySeconds <= 10 && r.reached100).length,
      laterChartCollapse: matches.filter(r => r.missingEarlySeconds !== null && r.missingEarlySeconds <= 10 && r.laterChartCollapse).length },
    simulation: { immediate: summarize('0'), wait10: summarize('10') },
    simulationEarlyCoverage: { immediate: summarize('0', true), wait10: summarize('10', true) } };
  const report = { summary, method: {
    scope: 'All locally tracked tokens first observed within the manifest 24-hour window, including rejected tokens. Not every Solana token.',
    priceSource: 'GMGN token_mcap_candles, 1s candle closes, default pool. Values are market caps; returns use ratios. Close is considered known at candle time +1s.',
    morphology: 'First decline >=10% from an already observed running high within the first 60s of candles, then >=5% from a running low within 60s of the decline. First bounce ends on 20% below that low, or 120s after confirmation.',
    hypotheticalRule: 'First decline >=20%, rebound >=5%, confirmation and buy both below 85% of frozen pre-dip base; target 90% of base, SL -20%, hold at most 60s. One trade per token.',
    fills: 'Next observed candle close after 2s, at most 15s extra gap; 1% buy premium and 1% sell discount. No interpolation. Also show an additional 10s wait after bounce confirmation.',
    fees: '$0.50 stake; 1% buy + 1% sell of stake, 0.000225 SOL gas/tip per side; historical SOL/USD from saved trades or 140 fallback.',
    limitations: ['Candle prices do not prove a tradable AMM route, available depth, or a fill on the original pool.',
      'Default GMGN pool can differ from the pool used by the bot. Raw pool metadata retained per token.',
      'Sparse/incomplete/near-zero residual-pool entry quotes remain unknown. Unknowns excluded from point estimate and also shown as full losses in a conservative bound.',
      'Thresholds are exploratory, not out-of-sample validated. No adaptive policy, positions or order execution changed.'] },
    rows, source: { manifestSha256: crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'manifest.json'))).digest('hex'),
      analyzerSha256: crypto.createHash('sha256').update(fs.readFileSync(fileURLToPath(import.meta.url))).digest('hex'),
      candleSha256: Object.fromEntries(M.tokens.map(t => { const p = path.join(root, 'candles', t.mint + '.json');
        return [t.mint, fs.existsSync(p) ? crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') : null]; })) } };
  fs.writeFileSync(path.join(root, 'analysis.json'), JSON.stringify(report, null, 2));
  const cols = ['symbol', 'mint', 'status', 'baseTime', 'earlyGapSeconds', 'dropPct', 'lowToBounceSec', 'peakBasePct', 'reached90', 'reached100', 'laterChartCollapse', 'recordedRug', 'sim0Status', 'sim0NetUsd', 'sim10Status', 'sim10NetUsd'];
  const table = rows.map(r => ({ symbol: r.symbol, mint: r.mint, status: r.pattern.status,
    baseTime: r.pattern.base?.time, earlyGapSeconds: r.missingEarlySeconds, dropPct: r.pattern.dropPct, lowToBounceSec: r.pattern.lowToBounceSec,
    peakBasePct: r.firstBouncePeakBasePct, reached90: r.reached90, reached100: r.reached100, laterChartCollapse: r.laterChartCollapse, recordedRug: r.recordedRug,
    sim0Status: r.scenarios['0'].status, sim0NetUsd: r.scenarios['0'].netUsd,
    sim10Status: r.scenarios['10'].status, sim10NetUsd: r.scenarios['10'].netUsd }));
  const csv = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
  fs.writeFileSync(path.join(root, 'all-tokens.csv'), cols.join(',') + '\n' + table.map(r => cols.map(k => csv(r[k])).join(',')).join('\n') + '\n');
  fs.writeFileSync(path.join(root, 'matched-tokens.csv'), cols.join(',') + '\n' + table.filter(r => r.status === 'BOUNCE').map(r => cols.map(k => csv(r[k])).join(',')).join('\n') + '\n');
  const escape = text => String(text ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  const wib = ms => new Date(ms).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false });
  const fmt = n => n === null || n === undefined ? '—' : n.toFixed(1);
  const tr = matches.map(r => `<tr><td>${escape(r.symbol)}<br><a href="https://gmgn.ai/sol/token/${r.mint}">${r.mint.slice(0, 8)}…${r.mint.slice(-4)}</a></td><td>${wib(r.pattern.base.time)}</td><td>−${fmt(r.pattern.dropPct)}%</td><td>${fmt(r.pattern.lowToBounceSec)} dtk</td><td>${fmt(r.firstBouncePeakBasePct)}%</td><td>${r.reached90 ? 'Ya' : 'Tidak'}</td><td>${r.laterChartCollapse ? 'Ya' : 'Tidak teramati'}</td><td>${r.missingEarlySeconds !== null && r.missingEarlySeconds <= 10 ? 'Awal ≤10 dtk' : `Awal terlambat ${fmt(r.missingEarlySeconds)} dtk`}</td></tr>`).join('');
  const early = summary.earlyCoverageMatches;
  fs.writeFileSync(path.join(root, 'report.html'), `<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Riset penurunan dan pantulan pertama</title><style>body{font:16px/1.6 system-ui;margin:24px auto;padding:0 18px;max-width:1200px;color:#182638;background:#f5f7fb}h1{font-size:25px}a{color:#1959ac}table{border-collapse:collapse;background:white;width:100%;font-size:14px}th,td{padding:12px;text-align:left;border-bottom:1px solid #dce2eb;vertical-align:top}th{background:#e5edf8;white-space:nowrap}.table{overflow:auto;border:1px solid #dce2eb;border-radius:10px}p{max-width:1000px}.note{padding:16px;background:#fff4da;border-radius:10px}</style><h1>Harga jatuh, kemudian memantul</h1><p>${wib(M.fromMs)} — ${wib(M.asOfMs)} WIB. Semua ${rows.length} token yang tercatat di sistem; bukan semua token Solana.</p><p><b>${early.count} pola dengan awal terekam ≤10 detik</b>; ${matches.length - early.count} tambahan memiliki awal terlambat. Dari ${early.count} tersebut, ${early.reached90} mencapai 90% base, ${early.reached100} mencapai 100% base, dan ${early.laterChartCollapse} kemudian jatuh sampai ≤5% base. Kejatuhan harga bukan bukti pasti LP ditarik atau no-route.</p><p>Base dibekukan pada puncak yang sudah terlihat sebelum penurunan pertama ≥10% dalam menit pertama rekaman. Pantulan dikonfirmasi setelah naik ≥5% dari titik rendah yang sudah terlihat. Kolom puncak hanya mengukur pantulan pertama; bukan puncak sepanjang umur token. Market cap dari candle GMGN 1 detik dinormalisasi sebagai persentase base. Tidak menggunakan harga open kecil pada candle peluncuran sebagai harga beli.</p><p class="note"><b>Simulasi terpisah, belum menjadi rules live:</b> penurunan ≥20%, konfirmasi pantulan ≥5%, entry di bawah 85% base, target 90% base, SL −20%, timeout 60 detik. Modal $0.50, jeda 2 detik, slippage 1% per sisi, fee dan gas. Pada kelompok dengan awal cukup: ${summary.simulationEarlyCoverage.immediate.simulated} simulasi selesai, ${summary.simulationEarlyCoverage.immediate.netWins} positif, laba bersih teoretis $${summary.simulationEarlyCoverage.immediate.netUsd.toFixed(3)}; ${summary.simulationEarlyCoverage.immediate.unknown} tidak dapat dinilai. Jika semua yang tidak pasti dianggap rugi penuh, hasil menjadi $${summary.simulationEarlyCoverage.immediate.conservativeUnknownLossNetUsd.toFixed(3)}. Candle bukan jaminan route atau harga eksekusi tersedia. Belum membuktikan strategi konsisten untung.</p><p><a href="matched-tokens.csv">Unduh ${matches.length} pola dan alamat lengkap</a> · <a href="all-tokens.csv">Unduh semua ${rows.length} token</a> · <a href="analysis.json">Metode dan hasil rinci</a></p><div class="table"><table><thead><tr><th>Token / mint</th><th>Base (WIB)</th><th>Turun sebelum pantulan</th><th>Rendah → konfirmasi</th><th>Puncak pantulan / base</th><th>Capai 90% base</th><th>Jatuh besar kemudian</th><th>Cakupan awal</th></tr></thead><tbody>${tr}</tbody></table></div></html>`);
  console.log(JSON.stringify(summary, null, 2));
  return report;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  if (!process.argv[2]) throw Error('Usage: research-first-dip-bounce.mjs research_directory');
  analyze(process.argv[2]);
}
