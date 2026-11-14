#!/usr/bin/env node
/**
 * scripts/generate-report-infographic.mjs
 *
 * Engine pembuat Infografis Scorecard Telegram per Skenario (Opsi A) & Ringkasan.
 * Menghasilkan kartu visual individual untuk tiap skenario secara ringan, cepat, & tajam.
 *
 * Penggunaan:
 *   node scripts/generate-report-infographic.mjs --scenario s14_net10
 *   node scripts/generate-report-infographic.mjs --net10  (menghasilkan AP1-10%, AP2-10%, AP3-10%)
 *   node scripts/generate-report-infographic.mjs --all    (semua 15 lane AP)
 */

import { chromium } from 'playwright';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { matchTradeComparison } from './scorecard-trade-comparison.mjs';
import { AP_QUOTE_LANE as ALL_AP_QUOTE_LANE, ALL_SCORECARD_LANES, SCORECARD_LANES } from './scorecard-lanes.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = join(__dirname, '..');

const STATE_FILE = join(ROOT, 'data', 'dryrun-3scenarios-live.json');
const CONFIG_FILE = join(ROOT, 'data', 'follower-autobuy-settings.json');

const BASE_LANES_METADATA = {
  s14_net10: {
    label: 'AP1-10%',
    fullName: 'AP1-10%: Bundler Runner Net 10%',
    rules: 'Bundler Rate ≥ 5.0% · Saldo Awal $20.00 · Modal $5.00/entry · Full Exit Net TP +10%',
    type: 'NET10',
    color: '#34d399'
  },
  s14_alpha_net10: {
    label: 'AP2-10%',
    fullName: 'AP2-10%: Bundler + 60s Grace Net 10%',
    rules: 'Grace Period ≥ 60s · Bundler ≥ 5.0% · Saldo Awal $20.00 · Modal $5.00/entry · Exit Net TP +10%',
    type: 'NET10',
    color: '#34d399'
  },
  s14_beta_net10: {
    label: 'AP3-10%',
    fullName: 'AP3-10%: Bundler + Grace + Hoarding Net 10%',
    rules: 'Grace ≥ 60s · Bundler ≥ 5.0% · Whale Hoarding Defense (+25% bag) · Exit Net TP +10%',
    type: 'NET10',
    color: '#34d399'
  },
  s14: {
    label: 'AP1',
    fullName: 'AP1: Bundler-Confirmed Runner (Wave Rider)',
    rules: 'Bundler Rate ≥ 5.0% · Saldo Awal $5.00 · Modal $5.00/entry · Multi-Stage TP (+50% / +100%)',
    type: 'STANDARD',
    color: '#38bdf8'
  },
  s14_alpha: {
    label: 'AP2',
    fullName: 'AP2: Bundler Runner + 60s Grace Period',
    rules: 'Grace Period ≥ 60s · Bundler ≥ 5.0% · Saldo Awal $5.00 · Modal $5.00/entry · TP 50% / 100%',
    type: 'STANDARD',
    color: '#38bdf8'
  },
  s14_beta: {
    label: 'AP3',
    fullName: 'AP3: Bundler Runner + 60s Grace + Hoarding Defense',
    rules: 'Grace ≥ 60s · Bundler ≥ 5% · Whale Hoarding Trap Defense · Saldo $5.00 · Modal $5.00',
    type: 'STANDARD',
    color: '#38bdf8'
  }
};
const LANES_METADATA = Object.freeze({ ...BASE_LANES_METADATA, ...SCORECARD_LANES });

function formatWib(ms) {
  if (!ms) return '-';
  const d = new Date(ms + 7 * 3600 * 1000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}:${String(d.getUTCSeconds()).padStart(2, '0')}`;
}

function formatWibDateTime(ms) {
  if (!ms) return '-';
  const d = new Date(ms + 7 * 3600 * 1000);
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${dd}/${mo}/${yyyy} · ${hh}:${mm} WIB`;
}

function normalizeLaneKey(raw) {
  const s = String(raw || '').toLowerCase().trim();
  if (['ap1-10%', 'ap1_net10', 's14_net10'].includes(s)) return 's14_net10';
  if (['ap2-10%', 'ap2_net10', 's14_alpha_net10'].includes(s)) return 's14_alpha_net10';
  if (['ap3-10%', 'ap3_net10', 's14_beta_net10'].includes(s)) return 's14_beta_net10';
  if (['ap1', 's14'].includes(s)) return 's14';
  if (['ap2', 's14_alpha'].includes(s)) return 's14_alpha';
  if (['ap3', 's14_beta', 's15'].includes(s)) return 's14_beta';
  return LANES_METADATA[s] ? s : null;
}

const BASE_AP_QUOTE_LANE = {
  s14: 'SCENARIO_14_BUNDLER_RUNNER',
  s14_alpha: 'SCENARIO_14_ALPHA_60S_GRACE',
  s14_beta: 'SCENARIO_14_BETA_HOARDING_DEFENSE',
  s14_net10: 'SCENARIO_14_BUNDLER_RUNNER_NET10',
  s14_alpha_net10: 'SCENARIO_14_ALPHA_60S_GRACE_NET10',
  s14_beta_net10: 'SCENARIO_14_BETA_HOARDING_DEFENSE_NET10'
};
const AP_QUOTE_LANE = Object.freeze({ ...BASE_AP_QUOTE_LANE, ...ALL_AP_QUOTE_LANE });

function loadComparisonData() {
  const quoteFile = join(ROOT, 'data', 'ap-paper-quotes.jsonl');
  const quotes = existsSync(quoteFile)
    ? readFileSync(quoteFile, 'utf8').split('\n').filter(Boolean).flatMap(line => {
      try { return [JSON.parse(line)]; } catch { return []; }
    })
    : [];
  let whaleEvents = [];
  try {
    const output = execFileSync('journalctl', [
      '--user', '-u', 'crypto-bot-wallet-follower.service',
      '--since', '24 hours ago', '--no-pager', '-o', 'short-iso'
    ], { encoding: 'utf8', maxBuffer: 100 * 1024 * 1024 });
    const lines = output.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const activity = line.match(/\[TARGET ACTIVITY\] (BUY|SELL)\s+.+?\s+\(([A-Za-z0-9]+)\.\.\.\)/);
      const timestamp = line.match(/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:[+-]\d\d:\d\d|Z))/)?.[1];
      if (!activity || !timestamp) continue;
      let priceUsd = null;
      for (const detail of lines.slice(i + 1, i + 6)) {
        if (detail.includes('[TARGET ACTIVITY] BUY') || detail.includes('[TARGET ACTIVITY] SELL')) break;
        const match = detail.match(/Price:\s*\$([0-9.eE+-]+)/);
        if (match) { priceUsd = Number(match[1]); break; }
      }
      const at = Date.parse(timestamp);
      if (!Number.isFinite(at) || !(priceUsd > 0)) continue;
      whaleEvents.push({
        mintPrefix: activity[2], side: activity[1], at, priceUsd,
        fullExit: activity[1] === 'SELL' && /SELL[_ ]ALL|FULL[_ ]EXIT/i.test(line)
      });
    }
  } catch (error) {
    console.warn('[SCORECARD] Whale journal unavailable; whale comparison cells will show UNKNOWN:', error.message);
  }
  return { quotes, whaleEvents };
}

function formatTokenPrice(priceUsd) {
  if (!(Number(priceUsd) > 0)) return 'UNKNOWN';
  const decimals = Math.max(8, Math.min(12, Math.floor(-Math.log10(priceUsd)) + 3));
  return `$${Number(priceUsd).toFixed(decimals)}`;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

function renderComparisonCell(event, source) {
  if (!event || !(event.priceUsd > 0)) return '<span class="comparison-missing">UNKNOWN</span>';
  return `<div class="comparison-time">${formatWib(event.at)}</div>
    <div class="comparison-price">${formatTokenPrice(event.priceUsd)}</div>
    <div class="comparison-source">${source}</div>`;
}

async function renderSingleScenarioCard(browser, state, laneKey, comparisonData) {
  const meta = LANES_METADATA[laneKey];
  const s = state[laneKey];
  if (!meta || !s) return null;

  const trades = s.closedTrades || [];
  const wins = trades.filter(t => (t.realizedPnlUsd || 0) > 0).length;
  const losses = trades.filter(t => (t.realizedPnlUsd || 0) < 0).length;
  const pnl = trades.reduce((acc, t) => acc + (t.realizedPnlUsd || 0), 0);
  const winRate = trades.length ? ((wins / trades.length) * 100).toFixed(1) : '0.0';
  const opens = s.openPositions || [];

  const holds = trades.map(t => (t.closedAt - t.openedAt) / 1000).filter(h => h > 0);
  const avgHold = holds.length ? Math.round(holds.reduce((a, b) => a + b, 0) / holds.length) : 0;

  const nowWib = formatWibDateTime(Date.now());
  const availableCash = s.availableCash || 0;
  const recentTrades = [...trades].sort((a, b) => (b.closedAt || 0) - (a.closedAt || 0)).slice(0, 10);
  const tradeRows = recentTrades.map((t, idx) => {
    const comparison = matchTradeComparison({
      quotes: comparisonData.quotes,
      whaleEvents: comparisonData.whaleEvents,
      lane: AP_QUOTE_LANE[laneKey],
      mint: t.mint,
      openedAt: t.openedAt,
      closedAt: t.closedAt
    });
    const whaleSellSource = comparison.whaleSell?.fullExit ? 'SELL_ALL confirmed' : 'SELL event · not full exit';
    return `
      <tr>
        <td class="row-number">${idx + 1}</td>
        <td class="token-cell"><strong>${escapeHtml(t.symbol || t.tokenName)}</strong><span class="coin-badge">${escapeHtml(t.mint ? t.mint.slice(0, 8) : '')}</span></td>
        <td>${renderComparisonCell(comparison.whaleBuy, 'event BUY awal')}</td>
        <td>${renderComparisonCell(comparison.apBuy, 'quote AMM paper')}</td>
        <td>${renderComparisonCell(comparison.whaleSell, whaleSellSource)}</td>
        <td>${renderComparisonCell(comparison.apSell, 'quote AMM paper')}</td>
        <td><span class="${(t.realizedPnlUsd || 0) >= 0 ? 'tag-win' : 'tag-loss'}">${(t.realizedPnlUsd || 0) >= 0 ? '+' : ''}$${(t.realizedPnlUsd || 0).toFixed(4)}<br>(${(t.roiPct || 0) >= 0 ? '+' : ''}${(t.roiPct || 0).toFixed(1)}%)</span></td>
        <td class="exit-reason">${escapeHtml(t.exitReason || '-')}</td>
      </tr>`;
  }).join('');

  const html = `
  <!DOCTYPE html>
  <html>
  <head>
    <meta charset="utf-8">
    <style>
      * { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
      body { background: #0b1120; color: #f8fafc; padding: 18px; width: 1260px; margin: 0 auto; }
      .card { background: #131d31; border-radius: 16px; border: 1px solid #22324e; padding: 22px; box-shadow: 0 16px 36px rgba(0,0,0,0.6); }
      
      .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 1px solid #22324e; padding-bottom: 16px; margin-bottom: 18px; }
      .title-row { display: flex; align-items: center; gap: 10px; margin-bottom: 6px; }
      .lane-title { font-size: 22px; font-weight: 800; color: #38bdf8; letter-spacing: -0.3px; }
      .badge-type { background: ${meta.type === 'STANDARD' ? 'rgba(56, 189, 248, 0.2)' : 'rgba(16, 185, 129, 0.2)'}; color: ${meta.type === 'STANDARD' ? '#38bdf8' : '#34d399'}; border: 1px solid ${meta.type === 'STANDARD' ? 'rgba(56, 189, 248, 0.4)' : 'rgba(16, 185, 129, 0.4)'}; padding: 3px 10px; border-radius: 9999px; font-size: 11px; font-weight: 700; }
      .lane-desc { font-size: 11px; color: #94a3b8; line-height: 1.4; }
      .meta-right { text-align: right; }
      .time-pill { background: #1e293b; color: #94a3b8; font-size: 11px; padding: 4px 10px; border-radius: 6px; border: 1px solid #334155; font-weight: 600; }

      .grid-kpi { display: grid; grid-template-columns: repeat(5, 1fr); gap: 10px; margin-bottom: 20px; }
      .kpi-box { background: #0f172a; border: 1px solid #1e293b; border-radius: 10px; padding: 12px 10px; text-align: center; }
      .kpi-lbl { font-size: 10px; color: #94a3b8; text-transform: uppercase; font-weight: 600; margin-bottom: 4px; }
      .kpi-val { font-size: 18px; font-weight: 800; }
      .val-green { color: #34d399; }
      .val-red { color: #f87171; }
      .val-cyan { color: #38bdf8; }
      .val-amber { color: #fbbf24; }

      .section-hdr { font-size: 12px; font-weight: 700; color: #cbd5e1; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 10px; display: flex; justify-content: space-between; align-items: center; }
      
      .open-box { background: rgba(56, 189, 248, 0.08); border: 1px dashed rgba(56, 189, 248, 0.3); border-radius: 10px; padding: 12px; margin-bottom: 16px; }
      .open-title { font-size: 11px; font-weight: 700; color: #38bdf8; margin-bottom: 6px; }
      .open-tag { display: inline-flex; align-items: center; gap: 8px; background: #0f172a; border: 1px solid #22324e; padding: 4px 10px; border-radius: 6px; font-size: 11px; margin-right: 8px; }

      .table-wrap { background: #182338; border: 1px solid #263857; border-radius: 12px; overflow: hidden; margin-bottom: 16px; }
      .trade-table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 10px; }
      .trade-table th { background: #0f172a; color: #94a3b8; text-align: left; padding: 9px 7px; font-weight: 600; font-size: 9px; border-bottom: 1px solid #263857; }
      .trade-table td { padding: 8px 7px; border-bottom: 1px solid #1e293b; vertical-align: middle; }
      .trade-table tr:last-child td { border-bottom: none; }

      .coin-badge { display: block; width: fit-content; font-family: monospace; font-size: 9px; padding: 2px 4px; margin-top: 4px; border-radius: 4px; background: #0f172a; border: 1px solid #263857; color: #94a3b8; }
      .row-number { color: #64748b; }
      .comparison-time { color: #cbd5e1; font-weight: 700; font-size: 10px; white-space: nowrap; }
      .comparison-price { color: #e2e8f0; font: 700 10px monospace; margin-top: 3px; white-space: nowrap; }
      .comparison-source { color: #64748b; font-size: 8px; line-height: 1.2; margin-top: 3px; }
      .comparison-missing { color: #64748b; font-size: 9px; font-style: italic; }
      .exit-reason { color: #cbd5e1; font-size: 9px; line-height: 1.3; overflow-wrap: anywhere; }
      .tag-win { background: rgba(52, 211, 153, 0.15); color: #34d399; border: 1px solid rgba(52, 211, 153, 0.3); padding: 2px 6px; border-radius: 4px; font-weight: 700; font-size: 10px; }
      .tag-loss { background: rgba(248, 113, 113, 0.15); color: #f87171; border: 1px solid rgba(248, 113, 113, 0.3); padding: 2px 6px; border-radius: 4px; font-weight: 700; font-size: 10px; }

      .footer { display: flex; justify-content: space-between; font-size: 10px; color: #64748b; padding-top: 8px; border-top: 1px solid #22324e; }
    </style>
  </head>
  <body>
    <div class="card">
      <div class="header">
        <div>
          <div class="title-row">
            <span class="lane-title">${meta.fullName}</span>
            <span class="badge-type">${meta.type === 'STANDARD' ? 'MULTI-STAGE TP' : `TARGET NET TP +${meta.type.slice(3)}%`}</span>
          </div>
          <div class="lane-desc">${meta.rules}</div>
        </div>
        <div class="meta-right">
          <div class="time-pill">${nowWib}</div>
        </div>
      </div>

      <div class="grid-kpi">
        <div class="kpi-box">
          <div class="kpi-lbl">Realized PnL</div>
          <div class="kpi-val ${pnl >= 0 ? 'val-green' : 'val-red'}">${pnl >= 0 ? '+' : ''}$${pnl.toFixed(4)}</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-lbl">Win Rate</div>
          <div class="kpi-val val-cyan">${winRate}%</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-lbl">Win / Loss</div>
          <div class="kpi-val">${wins}W / ${losses}L</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-lbl">Saldo Kas</div>
          <div class="kpi-val">$${availableCash.toFixed(2)}</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-lbl">Avg Hold</div>
          <div class="kpi-val val-amber">${avgHold}s</div>
        </div>
      </div>

      ${opens.length ? `
      <div class="open-box">
        <div class="open-title">🚨 POSISI TERBUKA AKTIF (${opens.length})</div>
        <div>
          ${opens.map(p => `
            <div class="open-tag">
              <strong>${p.symbol}</strong>
              <span class="coin-badge">${p.mint ? p.mint.slice(0, 8) : ''}</span>
              <span>Modal: $${p.costBasisUsd || 5}</span>
              <span class="${(p.unrealizedPnlUsd || 0) >= 0 ? 'val-green' : 'val-red'}">
                Float: ${(p.unrealizedPnlUsd || 0) >= 0 ? '+' : ''}$${(p.unrealizedPnlUsd || 0).toFixed(2)}
              </span>
              <span style="color:#64748b;">${formatWib(p.openedAt)}</span>
            </div>
          `).join('')}
        </div>
      </div>
      ` : ''}

      <div class="section-hdr">
        <span>RIWAYAT TRANSAKSI TERAKHIR (${Math.min(10, trades.length)} DARI ${trades.length} CLOSED)</span>
        <span style="color:#94a3b8; font-weight:400; font-size:10px;">Semua waktu WIB · harga per token</span>
      </div>

      <div class="table-wrap">
        <table class="trade-table">
          <colgroup>
            <col style="width:3%"><col style="width:10%"><col style="width:15%"><col style="width:15%">
            <col style="width:15%"><col style="width:15%"><col style="width:9%"><col style="width:18%">
          </colgroup>
          <thead>
            <tr>
              <th>#</th>
              <th>Token</th>
              <th>Whale BUY</th>
              <th>AP BUY</th>
              <th>Whale SELL*</th>
              <th>AP SELL</th>
              <th>Hasil</th>
              <th>Alasan Exit</th>
            </tr>
          </thead>
          <tbody>
            ${tradeRows}
          </tbody>
        </table>
      </div>

      <div class="footer">
        <span>* Whale SELL adalah event terdekat sebelum AP exit; bukan konfirmasi full exit kecuali SELL_ALL.</span>
        <span>AP BUY/SELL = quote AMM paper, bukan fill on-chain · DRY_RUN</span>
      </div>
    </div>
  </body>
  </html>
  `;

  const page = await browser.newPage({ viewport: { width: 1300, height: 950, deviceScaleFactor: 2 } });
  await page.setContent(html);
  const outPath = join(ROOT, 'data', `scorecard-${laneKey}.png`);
  await page.screenshot({ path: outPath, fullPage: true });
  await page.close();

  return { laneKey, label: meta.label, outPath, pnl, wins, losses, tradesCount: trades.length, winRate };
}

async function main() {
  const args = process.argv.slice(2);
  let targetScenarios = [];

  const scArgIdx = args.indexOf('--scenario');
  if (scArgIdx !== -1 && args[scArgIdx + 1]) {
    const norm = normalizeLaneKey(args[scArgIdx + 1]);
    if (norm) targetScenarios.push(norm);
  } else if (args.includes('--net10') || args.includes('--ap-net10')) {
    targetScenarios = ['s14_net10', 's14_alpha_net10', 's14_beta_net10'];
  } else if (args.includes('--all')) {
    targetScenarios = ALL_SCORECARD_LANES;
  } else {
    // Default fallback: 3 varian net10
    targetScenarios = ['s14_net10', 's14_alpha_net10', 's14_beta_net10'];
  }

  if (!existsSync(STATE_FILE)) {
    console.error(`State file not found: ${STATE_FILE}`);
    process.exit(1);
  }

  const state = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  const comparisonData = loadComparisonData();

  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const results = [];
  for (const laneKey of targetScenarios) {
    const res = await renderSingleScenarioCard(browser, state, laneKey, comparisonData);
    if (res) results.push(res);
  }

  await browser.close();

  console.log(`[GENERATED_${results.length}_SCORECARDS]`);
  for (const r of results) {
    console.log(`MEDIA_PATH: ${r.outPath} | ${r.label} | PnL: ${r.pnl >= 0 ? '+' : ''}$${r.pnl.toFixed(4)} (${r.wins}W/${r.losses}L)`);
  }
}

main().catch(err => {
  console.error('[ERROR]', err);
  process.exit(1);
});
