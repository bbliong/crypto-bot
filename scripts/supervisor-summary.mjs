#!/usr/bin/env node
// Laporan 15 menit TANPA AI: jalankan scanner + report + auto-promote, lalu cetak ringkasan 4 bagian (template).
// Usage: node scripts/supervisor-summary.mjs [--no-scan] [--no-apply]
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const run = (script, a = [], timeout = 120000) =>
  execFileSync('node', [join(ROOT, 'scripts', script), ...a], { cwd: ROOT, encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 });

if (!args.includes('--no-scan')) {
  try { run('syndicate-hierarchy-scanner.mjs', ['--once']); } catch (e) { console.error('⚠️ scanner gagal:', e.message.split('\n')[0]); }
}
const raw = run('adaptive-lane-helper.mjs', ['report']);
const d = JSON.parse(raw.slice(raw.indexOf('{')));
let applyLine = '(tidak diterapkan: --no-apply)';
if (!args.includes('--no-apply')) {
  try { applyLine = run('adaptive-lane-helper.mjs', ['auto-promote', '--trigger', 'SUMMARY_15M']).trim(); }
  catch (e) { applyLine = `⚠️ auto-promote gagal: ${(e.stderr || e.message).toString().split('\n')[0]}`; }
}
// baca policy terbaru setelah apply
const d2 = args.includes('--no-apply') ? d : JSON.parse((() => { const r = run('adaptive-lane-helper.mjs', ['report']); return r.slice(r.indexOf('{')); })());

const f1 = (n) => (n == null || Number.isNaN(Number(n)) ? '-' : `${Number(n) >= 0 ? '+' : ''}${Number(n).toFixed(2)}%`);
const sol = (n) => (n == null ? '-' : `${Number(n).toFixed(2)} SOL`);
const trailTxt = (p) => (p.trailingTriggerPercent > 0 ? `Mulai +${p.trailingTriggerPercent}% (jarak ${p.trailingDistancePercent}%)` : 'Tanpa Trailing');

const h = d.hierarchy || {};
const dev = h.activeDev || {};
const lead = h.activeLead || {};
const bun = h.bundlers || {};
const rb = d.rollingBacktest || {};
const pol = d2.currentPolicy || {};
const lane15 = d.last15MinTradesPerLane || {};
const laneAll = d.laneComparisonAll || {};
const shadow = d.postExitShadowSummary?.last60m || {};
const rejected = d.rejectedLast60m || [];
const fx = d.deepPatternForensics || {};
const tradeLines = lane15.lane5?.count
  ? `Lane 5: ${lane15.lane5.count} trade selesai (${lane15.lane5.wins}W / ${lane15.lane5.rugs}R, total ${f1(lane15.lane5.sumPct)})`
  : 'Belum ada trade Lane 5 yang selesai di 15 menit terakhir';
const otherLanes = ['lane1', 'lane2', 'lane3', 'lane4']
  .filter((k) => lane15[k]?.count)
  .map((k) => `${k.replace('lane', 'Lane ')} ${f1(lane15[k].sumPct)}`)
  .join(', ');

const out = [];
out.push(`### Laporan Otomatis 15 Menit — \`${d.nowWib}\` *(ringkasan template, tanpa AI)*`);
out.push('');
out.push('#### 1. Kondisi Lapangan & Aktivitas 15m');
out.push(`- **Dev aktif:** ${dev.label || '-'} — saldo **${sol(dev.balanceSol)}** (perubahan ${dev.deltaSol == null ? '-' : sol(dev.deltaSol)}, jeda ${dev.idleMinutes ?? '-'} menit)`);
out.push(`- **Lead MM:** jeda **${lead.idleMinutes ?? '-'} menit**, transaksi 30m: ${lead.txs30m ?? '-'}`);
out.push(`- **Bundler siap:** **${bun.activeReadyCount ?? '-'} / ${bun.totalTracked ?? '-'}** wallet, total **${sol(bun.totalSol)}** (${bun.loaded2SolCount ?? '-'} wallet ≥ 1,5 SOL)`);
out.push(`- **DEX aktif:** ${(fx.activeDexes || []).join(', ') || '-'}`);
out.push(`- **Trade 15m:** ${tradeLines}${otherLanes ? `; lane lain: ${otherLanes}` : ''}`);
out.push(`- **Penolakan gerbang (60m):** ${rejected.length} token${rejected.length ? ` (terakhir ${rejected[rejected.length - 1].timeWib}: ${rejected[rejected.length - 1].reason.split(' (')[0]})` : ''}`);
out.push(`- **Shadow (60m):** ${shadow.count || 0} pantauan, ${shadow.removedCount || 0} cabut LP, rata-rata puncak ${shadow.avgPeakGainPct != null ? f1(shadow.avgPeakGainPct) : '-'}`);
if (fx.activityLogSignals?.poolTooOld?.length) out.push(`- **Token terlalu tua ditolak:** ${fx.activityLogSignals.poolTooOld.length} kejadian (log)`);
out.push('');
out.push('#### 2. Top 5 Kandidat Rumus (12 Trade Terakhir + Shadow)');
out.push('| Rank | Take Profit | Trailing | Timeout | Stop Loss | Profit 12T | Menang / Rug | Status |');
out.push('| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |');
for (const c of rb.top5Candidates || []) {
  const p = c.params;
  const used = c.label === pol.regime;
  out.push(`| ${used ? `**${c.rank}**` : c.rank} | +${p.tpPercent}% | ${trailTxt(p)} | ${p.hardTimeoutSeconds} dtk | ${p.stopLossPercent}% | ${f1(c.sumPct)} | ${c.wins} / ${c.rugs} | ${used ? '⭐ **DIPAKAI**' : c.rugs > 0 ? 'Dilewati (ada rug)' : 'Cadangan'} |`);
}
out.push('');
out.push('#### 3. Perbandingan Performa Lane');
out.push('| Lane | 15m Terakhir | Total Profit | Menang / Rug |');
out.push('| :--- | :---: | :---: | :---: |');
for (const k of ['lane1', 'lane4', 'lane5']) {
  const a = laneAll[k] || {};
  const r = lane15[k] || {};
  out.push(`| **${k.replace('lane', 'Lane ')}** | ${r.count ? `${f1(r.sumPct)} (${r.wins}W / ${r.rugs}R)` : '0 trade'} | ${f1(a.sumPct)} | ${a.wins ?? '-'} / ${a.rugs ?? '-'} |`);
}
out.push('');
out.push('#### 4. Rumus Aktif Untuk Next Trade & Alasan');
out.push('- **Take Profit:** `+' + pol.tpPercent + '%`');
out.push(`- **Trailing:** ${trailTxt(pol)}`);
out.push(`- **Timeout:** \`${pol.hardTimeoutSeconds} detik\` (batas umur pool \`${pol.maxPoolAgeSeconds} detik\`)`);
out.push(`- **Stop Loss:** \`${pol.stopLossPercent}%\``);
out.push(`- **Gate Masuk:** \`${pol.wsGateMaxPoolAgeSeconds} detik\``);
out.push('');
out.push(`**Alasan:** ${pol.reason || '-'}`);
out.push(`*(Seleksi otomatis: ${rb.promotedSelectionReason || '-'}; rug < 220s di 12 trade: ${rb.rugsUnder220s ?? '-'}.)*`);
out.push(`> ${applyLine}`);
out.push('');
const guard = pol.pauseEntries === false && pol.allowNoDevStale === false && pol.allowModeA === true && pol.allowModeB === false && pol.enableStall4sGuard === false && pol.ignorePartialRemoveMinSol === 15 && pol.zeroLagMinBundlerDumpUsd === 1000;
out.push(guard ? 'Guardrails aman ✓' : '🚨 GUARDRAIL TIDAK SESUAI — periksa flash-adaptive-policy.json');

const text = out.join('\n') + '\n';
const outDir = join(ROOT, 'data', 'follower-flash');
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'supervisor-summary-latest.md'), text);
console.log(text);
