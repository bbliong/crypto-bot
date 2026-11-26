#!/usr/bin/env node
/**
 * Standalone Syndicate Hierarchy & Rotation Intelligence Dashboard (Port 4194)
 *
 * Completely isolated from trading workers & Chrome CDP.
 * Runs an automatic on-chain hierarchy check every 30 minutes to analyze
 * Dev -> Relayer -> Lead MM -> Bundler Army movements and detect rotations early.
 */

import http from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import {
  STATE_FILE,
  HISTORY_FILE,
  runHierarchyScan,
  fmtWib,
} from './syndicate-hierarchy-scanner.mjs';

const PORT = Number(process.env.SYNDICATE_HIERARCHY_PORT ?? 4194);
const SCAN_INTERVAL_MS = Number(process.env.SYNDICATE_SCAN_INTERVAL_MS ?? 30 * 60 * 1000); // 30 menit

let isScanning = false;
let lastScanError = null;
let nextScheduledScanAt = Date.now() + SCAN_INTERVAL_MS;

function safeReadState() {
  try {
    if (existsSync(STATE_FILE)) {
      return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    }
  } catch {}
  return null;
}

function safeReadHistory(limit = 96) {
  try {
    if (!existsSync(HISTORY_FILE)) return [];
    const lines = readFileSync(HISTORY_FILE, 'utf8').trim().split('\n').filter(Boolean);
    return lines
      .slice(-limit)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .reverse();
  } catch {
    return [];
  }
}

async function triggerScan(reason = 'scheduled') {
  if (isScanning) {
    return { started: false, message: 'Scan sedang berjalan...' };
  }
  isScanning = true;
  lastScanError = null;
  const startLabel = fmtWib(Date.now());
  console.log(`[${startLabel}] 🔍 Starting syndicate hierarchy scan (${reason})...`);
  try {
    const state = await runHierarchyScan(reason);
    console.log(
      `[${fmtWib(Date.now())}] ✅ Scan done (${state.scanDurationMs}ms) | Shift=${state.shiftStatus} | ` +
      `Dev=${state.summary.activeDev?.addr.slice(0, 8)}(${state.summary.activeDev?.balanceSol} SOL) | ` +
      `Lead=${state.summary.activeLead?.addr.slice(0, 8)}(${state.summary.activeLead?.balanceSol} SOL, ${state.summary.activeLead?.txs30m} tx/30m) | ` +
      `Bundlers=${state.summary.bundlers.activeReadyCount}/${state.summary.bundlers.totalTracked} | Alerts=${state.alerts.length}`
    );
    return { started: true, ok: true, state };
  } catch (err) {
    lastScanError = String(err?.message || err);
    console.error(`[${fmtWib(Date.now())}] ❌ Scan failed:`, lastScanError);
    return { started: true, ok: false, error: lastScanError };
  } finally {
    isScanning = false;
    if (reason === 'scheduled' || reason === 'startup') {
      nextScheduledScanAt = Date.now() + SCAN_INTERVAL_MS;
    }
  }
}

// Startup check: scan immediately if no state or state older than 10 minutes
const existing = safeReadState();
if (!existing || Date.now() - (existing.updatedAtMs || 0) > 10 * 60 * 1000) {
  triggerScan('startup').catch(() => {});
} else {
  const remaining = Math.max(60_000, SCAN_INTERVAL_MS - (Date.now() - existing.updatedAtMs));
  nextScheduledScanAt = Date.now() + remaining;
}

// Strict 30-minute recurring scan scheduler
setInterval(() => {
  triggerScan('scheduled').catch(() => {});
}, SCAN_INTERVAL_MS);

// ── HTTP Server ─────────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return;
  }

  if (url.pathname === '/api/state' || url.pathname.endsWith('/api/state')) {
    const state = safeReadState();
    const history = safeReadHistory(48);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(
      JSON.stringify({
        ok: true,
        isScanning,
        lastScanError,
        scanIntervalMinutes: Math.round(SCAN_INTERVAL_MS / 60000),
        nextScheduledScanAt,
        nextScheduledScanWib: fmtWib(nextScheduledScanAt),
        state,
        history,
      })
    );
    return;
  }

  if (url.pathname === '/api/history' || url.pathname.endsWith('/api/history')) {
    const limit = Math.min(240, Math.max(1, Number(url.searchParams.get('limit') || 96)));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ ok: true, history: safeReadHistory(limit) }));
    return;
  }

  if ((url.pathname === '/api/scan' || url.pathname.endsWith('/api/scan')) && req.method === 'POST') {
    if (isScanning) {
      res.writeHead(202, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ ok: true, started: false, message: 'Scan sudah sedang berjalan.' }));
      return;
    }
    // Kick off scan asynchronously so HTTP responds fast
    triggerScan('manual').catch(() => {});
    res.writeHead(202, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ ok: true, started: true, message: 'Manual scan dimulai (selesai ~5-10 detik).' }));
    return;
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(renderHtml());
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not Found');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`🕸️ Syndicate Hierarchy & Intelligence Dashboard listening on http://0.0.0.0:${PORT}`);
  console.log(`   Auto-scan interval: every ${Math.round(SCAN_INTERVAL_MS / 60000)} minutes (standalone, zero worker interference)`);
});

// ── Dashboard HTML ──────────────────────────────────────────────────────────
function renderHtml() {
  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>🕸️ SYNDICATE HIERARCHY & ROTATION RADAR | cr.bbliong.io/s</title>
  <style>
    :root {
      --bg: #090d16;
      --panel: #0f172a;
      --card: #141e33;
      --border: #1e293b;
      --border-hi: #334155;
      --text: #f1f5f9;
      --muted: #94a3b8;
      --indigo: #818cf8;
      --cyan: #06b6d4;
      --emerald: #10b981;
      --amber: #f59e0b;
      --rose: #f43f5e;
      --purple: #a855f7;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { max-width: 100%; overflow-x: hidden; -webkit-tap-highlight-color: transparent; }
    body {
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      padding: 22px 18px 48px;
      line-height: 1.5;
    }
    .container { max-width: 1580px; margin: 0 auto; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }

    /* Header */
    .header {
      display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center;
      gap: 14px; padding-bottom: 16px; margin-bottom: 20px; border-bottom: 1px solid var(--border);
    }
    .header h1 {
      font-size: 1.48rem; font-weight: 800;
      background: linear-gradient(135deg, #38bdf8, #a78bfa, #f472b6);
      -webkit-background-clip: text; -webkit-text-fill-color: transparent;
    }
    .subtitle { color: var(--muted); font-size: 0.85rem; margin-top: 3px; }
    .header-actions { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
    .pill {
      display: inline-flex; align-items: center; gap: 7px;
      padding: 6px 12px; border-radius: 999px; font-size: 0.76rem; font-weight: 700;
      border: 1px solid var(--border-hi); background: var(--card); color: #cbd5e1;
    }
    .pill.live { border-color: rgba(16,185,129,.45); background: rgba(16,185,129,.12); color: var(--emerald); }
    .pill.warm { border-color: rgba(245,158,11,.45); background: rgba(245,158,11,.12); color: var(--amber); }
    .pill.off  { border-color: rgba(148,163,184,.35); background: rgba(148,163,184,.1); color: #cbd5e1; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
    .btn {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 8px 14px; border-radius: 8px; border: 1px solid #4f46e5;
      background: #4338ca; color: #fff; font-size: 0.8rem; font-weight: 700;
      cursor: pointer; text-decoration: none; transition: .15s;
    }
    .btn:hover { background: #4f46e5; }
    .btn:disabled { opacity: .55; cursor: not-allowed; }
    .btn.secondary { background: #1e293b; border-color: #334155; color: #cbd5e1; }
    .btn.secondary:hover { background: #334155; color: #fff; }

    /* Alert Banner */
    .alerts-wrap { display: flex; flex-direction: column; gap: 8px; margin-bottom: 18px; }
    .alert-box {
      padding: 12px 16px; border-radius: 10px; font-size: 0.86rem; font-weight: 600;
      display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; word-break: break-word;
    }
    .alert-box.CRITICAL { background: rgba(244,63,94,.16); border: 1px solid rgba(244,63,94,.55); color: #fecdd3; }
    .alert-box.WARNING  { background: rgba(245,158,11,.15); border: 1px solid rgba(245,158,11,.5); color: #fde68a; }
    .alert-box.OK       { background: rgba(16,185,129,.1); border: 1px solid rgba(16,185,129,.35); color: #a7f3d0; }

    /* KPI Strip */
    .kpi-grid {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
      gap: 14px; margin-bottom: 22px;
    }
    .kpi {
      background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 15px 17px; min-width: 0;
    }
    .kpi-label { font-size: 0.74rem; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); font-weight: 700; }
    .kpi-val { font-size: 1.45rem; font-weight: 800; margin-top: 4px; color: #f8fafc; word-break: break-word; }
    .kpi-sub { font-size: 0.78rem; color: var(--muted); margin-top: 4px; }

    /* Hierarchy Visual Tree */
    .section {
      background: var(--panel); border: 1px solid var(--border); border-radius: 14px;
      padding: 18px 20px; margin-bottom: 20px;
    }
    .section-head {
      display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center;
      gap: 10px; margin-bottom: 14px;
    }
    .section-title { font-size: 1.02rem; font-weight: 800; color: #f8fafc; display: flex; align-items: center; gap: 8px; }
    .section-hint { font-size: 0.78rem; color: var(--muted); }

    .tier-block {
      background: rgba(20, 30, 51, 0.75); border: 1px solid var(--border);
      border-radius: 12px; padding: 14px 16px; position: relative;
    }
    .tier-header {
      font-size: 0.75rem; font-weight: 800; text-transform: uppercase; letter-spacing: .06em;
      margin-bottom: 10px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 6px;
    }
    .tier-arrow {
      text-align: center; padding: 6px 0; color: var(--cyan); font-size: 0.78rem; font-weight: 700;
      letter-spacing: .03em;
    }
    .node-row {
      display: flex; flex-wrap: wrap; gap: 10px; align-items: stretch;
    }
    .node-card {
      flex: 1 1 240px; max-width: 360px; background: #0b1222; border: 1px solid var(--border-hi);
      border-radius: 10px; padding: 11px 13px; display: flex; flex-direction: column; gap: 5px; min-width: 0;
    }
    .node-card.active-dev  { border-color: rgba(16,185,129,.7); box-shadow: 0 0 14px rgba(16,185,129,.15); }
    .node-card.active-lead { border-color: rgba(168,85,247,.75); box-shadow: 0 0 14px rgba(168,85,247,.18); }
    .node-card.chokepoint  { border-color: rgba(6,182,212,.75); box-shadow: 0 0 14px rgba(6,182,212,.15); }
    .node-card.demoted     { border-color: rgba(245,158,11,.45); opacity: .9; }
    .node-card.dormant     { opacity: .68; }
    .node-top { display: flex; justify-content: space-between; align-items: center; gap: 6px; flex-wrap: wrap; }
    .node-title { font-size: 0.84rem; font-weight: 800; color: #f8fafc; }
    .node-addr { font-size: 0.73rem; color: #93c5fd; word-break: break-all; }
    .node-metrics { font-size: 0.77rem; color: #cbd5e1; display: flex; flex-wrap: wrap; gap: 8px; }
    .node-note { font-size: 0.72rem; color: var(--muted); word-break: break-word; }

    .badge {
      display: inline-block; padding: 2px 7px; border-radius: 5px;
      font-size: 0.67rem; font-weight: 800; letter-spacing: .03em; white-space: nowrap;
    }
    .b-green  { background: rgba(16,185,129,.18); color: #34d399; border: 1px solid rgba(16,185,129,.4); }
    .b-cyan   { background: rgba(6,182,212,.18); color: #22d3ee; border: 1px solid rgba(6,182,212,.4); }
    .b-purple { background: rgba(168,85,247,.2); color: #d8b4fe; border: 1px solid rgba(168,85,247,.45); }
    .b-amber  { background: rgba(245,158,11,.18); color: #fbbf24; border: 1px solid rgba(245,158,11,.4); }
    .b-rose   { background: rgba(244,63,94,.2); color: #fda4af; border: 1px solid rgba(244,63,94,.45); }
    .b-slate  { background: rgba(148,163,184,.14); color: #cbd5e1; border: 1px solid rgba(148,163,184,.3); }

    /* Handoff Chain Strip */
    .handoff-strip {
      display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; padding-top: 10px;
      border-top: 1px dashed var(--border-hi); font-size: 0.75rem; color: #cbd5e1;
    }
    .handoff-chip {
      background: #0b1222; border: 1px solid #334155; border-radius: 7px; padding: 5px 9px;
      word-break: break-word; overflow-wrap: anywhere; max-width: 100%;
    }

    /* Two-column tables */
    .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 440px), 1fr)); gap: 18px; margin-bottom: 20px; }

    /* Tables */
    .table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; }
    table { width: 100%; border-collapse: collapse; font-size: 0.8rem; }
    th, td { padding: 8px 10px; text-align: left; border-bottom: 1px solid var(--border); }
    th { font-size: 0.72rem; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); background: rgba(15,23,42,.7); position: sticky; top: 0; white-space: nowrap; }
    tr:hover td { background: rgba(30,41,59,.35); }
    a.ext { color: #60a5fa; text-decoration: none; font-weight: 600; }
    a.ext:hover { text-decoration: underline; }
    .pos { color: var(--emerald); font-weight: 700; }
    .neg { color: var(--rose); font-weight: 700; }

    .filter-tabs { display: flex; gap: 6px; flex-wrap: wrap; }
    .ftab {
      padding: 6px 11px; border-radius: 6px; font-size: 0.74rem; font-weight: 700;
      border: 1px solid var(--border-hi); background: #0b1222; color: var(--muted); cursor: pointer; min-height: 34px;
    }
    .ftab.active { background: #312e81; border-color: #6366f1; color: #e0e7ff; }

    /* Mobile-First Responsive Adjustments */
    @media (max-width: 768px) {
      body { padding: 12px 10px 32px; }
      .header { gap: 10px; padding-bottom: 12px; margin-bottom: 14px; }
      .header h1 { font-size: 1.18rem; }
      .subtitle { font-size: 0.77rem; }
      .header-actions { width: 100%; gap: 8px; }
      .pill { font-size: 0.72rem; padding: 6px 10px; flex: 1 1 auto; justify-content: center; }
      .btn { min-height: 42px; flex: 1 1 auto; justify-content: center; font-size: 0.82rem; }
      .kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-bottom: 14px; }
      .kpi { padding: 11px 12px; }
      .kpi-val { font-size: 1.12rem; }
      .kpi-sub { font-size: 0.72rem; }
      .section { padding: 12px; margin-bottom: 14px; }
      .tier-block { padding: 11px; }
      .node-card { flex: 1 1 100%; max-width: 100%; }
      .grid-2 { grid-template-columns: 1fr; gap: 14px; }
      .filter-tabs { width: 100%; }
      .ftab { flex: 1 1 calc(50% - 6px); text-align: center; min-height: 36px; }
      th, td { padding: 7px 7px; font-size: 0.74rem; }
    }
    @media (max-width: 420px) {
      .kpi-grid { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <div>
        <h1>🕸️ SYNDICATE HIERARCHY & ROTATION RADAR</h1>
        <div class="subtitle">Dashboard Analisa Mandiri (Terpisah dari Worker Trading) · Auto-Scan On-Chain Tiap 30 Menit · Dev → Relayer → Lead MM → Bundler Army</div>
      </div>
      <div class="header-actions">
        <span id="shift-pill" class="pill off"><span class="dot"></span> Loading...</span>
        <span id="countdown-pill" class="pill mono">Next 30m scan: --:--</span>
        <a href="https://cr.bbliong.io/x" target="_blank" class="btn secondary">⚡ Flash Bot (/x) ↗</a>
        <button id="btn-scan" class="btn" onclick="triggerManualScan()">🔄 Scan Sekarang</button>
      </div>
    </div>

    <div id="alerts-wrap" class="alerts-wrap"></div>

    <div class="kpi-grid" id="kpi-grid">
      <div class="kpi"><div class="kpi-label">Memuat data on-chain...</div><div class="kpi-val">--</div></div>
    </div>

    <!-- HIERARCHY TREE -->
    <div class="section">
      <div class="section-head">
        <div class="section-title">🏛️ Peta Hirarki Sindikat (Real-Time On-Chain)</div>
        <div class="section-hint" id="last-scan-meta">Last scan: -</div>
      </div>

      <!-- TIER 1: DEVS -->
      <div class="tier-block">
        <div class="tier-header" style="color:#34d399;">
          <span>TIER 1 · DEV CREATORS & ESTAFET MODAL (DAMM v2)</span>
          <span class="mono" style="color:var(--muted); font-weight:600;">Pantau transfer ≥100 SOL keluar untuk deteksi Dev 9+</span>
        </div>
        <div class="node-row" id="tier-devs"></div>
        <div class="handoff-strip" id="handoff-strip"></div>
      </div>

      <div class="tier-arrow">⬇ Suntikan Modal 26–50 SOL per Launch melewati Chokepoint Relayer ⬇</div>

      <!-- TIER 2: RELAYERS -->
      <div class="tier-block">
        <div class="tier-header" style="color:#22d3ee;">
          <span>TIER 2 · CHOKEPOINT RELAYERS (RADAR PREDIKSI LEAD BARU)</span>
          <span class="mono" style="color:var(--muted); font-weight:600;">Jika GWMHifiB kirim ≥15 SOL ke alamat baru → ALERT CRITICAL</span>
        </div>
        <div class="node-row" id="tier-relayers"></div>
      </div>

      <div class="tier-arrow">⬇ Eksekutor Utama (Anchor Buy 40–50 SOL) vs Ex-Whale Turun Kasta ⬇</div>

      <!-- TIER 3: LEADS -->
      <div class="tier-block">
        <div class="tier-header" style="color:#d8b4fe;">
          <span>TIER 3 · LEAD MM & EX-WHALE STATUS</span>
          <span class="mono" style="color:var(--muted); font-weight:600;">Pergerakan 30m terakhir & token terbaru yang disentuh</span>
        </div>
        <div class="node-row" id="tier-leads"></div>
      </div>

      <div class="tier-arrow">⬇ Pasukan Pendamping Volume (Distribusi Batch 2.00 SOL langsung dari Dev Aktif) ⬇</div>

      <!-- TIER 4: BUNDLER ARMY -->
      <div class="tier-block">
        <div class="tier-header" style="color:#fbbf24;">
          <span id="bundler-tier-title">TIER 4 · BUNDLER VOLUME ARMY (POLA 2.00 SOL)</span>
          <div class="filter-tabs">
            <button class="ftab active" onclick="setBundlerFilter('READY', this)">Siap Tempur (≥0.3 SOL)</button>
            <button class="ftab" onclick="setBundlerFilter('CORE', this)">Core 23</button>
            <button class="ftab" onclick="setBundlerFilter('BATCH_2SOL', this)">Batch 2-SOL Baru</button>
            <button class="ftab" onclick="setBundlerFilter('ALL', this)">Semua</button>
          </div>
        </div>
        <div class="table-wrap" style="max-height: 330px; overflow-y: auto;">
          <table>
            <thead>
              <tr>
                <th>Wallet</th>
                <th>Kategori</th>
                <th>Saldo SOL</th>
                <th>Status</th>
                <th>Didanai Oleh Dev</th>
                <th>Link</th>
              </tr>
            </thead>
            <tbody id="tbody-bundlers"></tbody>
          </table>
        </div>
      </div>
    </div>

    <!-- TWO COLUMNS: RELAYER FLOWS & 30-MIN TIMELINE -->
    <div class="grid-2">
      <div class="section">
        <div class="section-head">
          <div class="section-title">💸 Arus Dana Chokepoint Relayer Terbaru</div>
          <div class="section-hint">Dev → Relayer → Lead MM</div>
        </div>
        <div class="table-wrap" style="max-height: 380px; overflow-y: auto;">
          <table>
            <thead>
              <tr>
                <th>Waktu (WIB)</th>
                <th>Dari Dev</th>
                <th>Relayer</th>
                <th>Ke Lead</th>
                <th>Jumlah</th>
              </tr>
            </thead>
            <tbody id="tbody-flows"></tbody>
          </table>
        </div>
      </div>

      <div class="section">
        <div class="section-head">
          <div class="section-title">🕒 Riwayat Pergerakan Per 30 Menit</div>
          <div class="section-hint">Log historis otomatis (history.jsonl)</div>
        </div>
        <div class="table-wrap" style="max-height: 380px; overflow-y: auto;">
          <table>
            <thead>
              <tr>
                <th>Scan (WIB)</th>
                <th>Shift</th>
                <th>Dev Aktif (SOL / Δ)</th>
                <th>Lead (SOL / 30m Tx)</th>
                <th>Flow 30m</th>
                <th>Launch / Pull</th>
                <th>Army Siap</th>
              </tr>
            </thead>
            <tbody id="tbody-history"></tbody>
          </table>
        </div>
      </div>
    </div>
  </div>

  <script>
    let latestData = null;
    let bundlerFilter = 'READY';

    function shortAddr(a) {
      if (!a || a.length < 12) return a || '-';
      return a.slice(0, 6) + '...' + a.slice(-4);
    }
    function gmgnLink(a) {
      return '<a class="ext" href="https://gmgn.ai/sol/address/' + a + '" target="_blank">GMGN ↗</a>';
    }
    function solscanLink(a) {
      return '<a class="ext" href="https://solscan.io/account/' + a + '" target="_blank">Solscan ↗</a>';
    }
    function tokenLink(m) {
      return '<a class="ext mono" href="https://gmgn.ai/sol/token/' + m + '" target="_blank">' + m.slice(0, 6) + '</a>';
    }
    function statusBadge(st) {
      const map = {
        ACTIVE_DEV: ['b-green', 'ACTIVE DEV'],
        ACTIVE_NOW: ['b-green', 'ACTIVE NOW'],
        ACTIVE_RECENT: ['b-cyan', 'RECENT'],
        IDLE: ['b-amber', 'IDLE'],
        DORMANT: ['b-slate', 'DORMANT'],
        LOADED_2SOL: ['b-green', 'LOADED ≥1.5 SOL'],
        ACTIVE_READY: ['b-cyan', 'READY ≥0.3 SOL'],
        LOW_SOL: ['b-amber', 'LOW SOL'],
        DRAINED: ['b-slate', 'DRAINED'],
        ON_SHIFT_LIVE: ['b-green', 'ON-SHIFT'],
        RECENTLY_ACTIVE: ['b-amber', 'WARM'],
        OFF_SHIFT: ['b-slate', 'OFF-SHIFT'],
      };
      const [cls, txt] = map[st] || ['b-slate', st || '-'];
      return '<span class="badge ' + cls + '">' + txt + '</span>';
    }
    function fmtDelta(v) {
      if (v === null || v === undefined) return '';
      const sign = v >= 0 ? '+' : '';
      return '<span class="' + (v >= 0 ? 'pos' : 'neg') + '">(' + sign + v.toFixed(2) + ')</span>';
    }

    function setBundlerFilter(f, btn) {
      bundlerFilter = f;
      document.querySelectorAll('.ftab').forEach(b => b.classList.remove('active'));
      if (btn) btn.classList.add('active');
      if (latestData?.state) renderBundlers(latestData.state.bundlers || []);
    }

    function renderBundlers(bundlers) {
      let list = bundlers;
      if (bundlerFilter === 'READY') list = bundlers.filter(b => b.balanceSol >= 0.3);
      else if (bundlerFilter === 'CORE') list = bundlers.filter(b => b.tier === 'CORE');
      else if (bundlerFilter === 'BATCH_2SOL') list = bundlers.filter(b => b.tier === 'BATCH_2SOL');

      const tbody = document.getElementById('tbody-bundlers');
      if (!list.length) {
        tbody.innerHTML = '<tr><td colspan="6" style="color:var(--muted); text-align:center;">Tidak ada bundler pada filter ini.</td></tr>';
        return;
      }
      tbody.innerHTML = list.map(b =>
        '<tr>' +
          '<td class="mono"><strong>' + shortAddr(b.addr) + '</strong> <span style="color:var(--muted); font-size:0.72rem;">' + (b.label || '') + '</span></td>' +
          '<td><span class="badge ' + (b.tier === 'CORE' ? 'b-purple' : 'b-amber') + '">' + b.tier + '</span></td>' +
          '<td class="mono" style="font-weight:700;">' + b.balanceSol.toFixed(3) + ' SOL</td>' +
          '<td>' + statusBadge(b.status) + '</td>' +
          '<td class="mono">' + (b.fundedByDev ? shortAddr(b.fundedByDev) + (b.lastFundedWib ? ' (' + b.lastFundedWib.slice(11, 16) + ')' : '') : '-') + '</td>' +
          '<td>' + gmgnLink(b.addr) + ' · ' + solscanLink(b.addr) + '</td>' +
        '</tr>'
      ).join('');
    }

    function renderAll(data) {
      latestData = data;
      const s = data.state;

      const btn = document.getElementById('btn-scan');
      btn.disabled = !!data.isScanning;
      btn.textContent = data.isScanning ? '⏳ Scanning On-Chain...' : '🔄 Scan Sekarang';

      if (!s) {
        document.getElementById('alerts-wrap').innerHTML =
          '<div class="alert-box WARNING">⏳ Scan awal sedang berjalan di background, data akan muncul otomatis dalam beberapa detik...</div>';
        return;
      }

      // Shift Pill
      const sp = document.getElementById('shift-pill');
      if (s.shiftStatus === 'ON_SHIFT_LIVE') {
        sp.className = 'pill live';
        sp.innerHTML = '<span class="dot"></span> SINDIKAT ON-SHIFT (AKTIF)';
      } else if (s.shiftStatus === 'RECENTLY_ACTIVE') {
        sp.className = 'pill warm';
        sp.innerHTML = '<span class="dot"></span> BARU AKTIF (<45m)';
      } else {
        sp.className = 'pill off';
        sp.innerHTML = '<span class="dot"></span> OFF-SHIFT / IDLE';
      }

      document.getElementById('last-scan-meta').textContent =
        'Last scan: ' + s.updatedAtWib + ' WIB (' + s.scanDurationMs + 'ms · ' + s.scanReason + ')';

      // Alerts
      const aw = document.getElementById('alerts-wrap');
      if (s.alerts && s.alerts.length > 0) {
        aw.innerHTML = s.alerts.map(a =>
          '<div class="alert-box ' + a.severity + '"><span>🚨 [' + a.code + '] ' + a.message + '</span>' +
          (a.wallet ? gmgnLink(a.wallet) : '') + '</div>'
        ).join('');
      } else {
        aw.innerHTML = '<div class="alert-box OK">✅ Tidak ada anomali rotasi baru — Struktur aktif stabil: ' +
          (s.summary.activeDev?.label || '-') + ' → GWMHifiB → ' + (s.summary.activeLead?.label || '-') + '</div>';
      }

      // KPIs
      const ad = s.summary.activeDev || {};
      const al = s.summary.activeLead || {};
      const pr = s.summary.primaryRelayer || {};
      const bd = s.summary.bundlers || {};
      document.getElementById('kpi-grid').innerHTML =
        '<div class="kpi"><div class="kpi-label">Active Dev (' + (ad.label || '-') + ')</div>' +
          '<div class="kpi-val mono">' + (ad.balanceSol ?? 0).toFixed(2) + ' SOL ' + fmtDelta(ad.deltaSol) + '</div>' +
          '<div class="kpi-sub">Launch 30m: <strong>' + (ad.launches30m ?? 0) + '</strong> (2h: ' + (ad.launches2h ?? 0) + ') · LP Pull 30m: ' + (ad.lpRemoves30m ?? 0) + '</div></div>' +
        '<div class="kpi"><div class="kpi-label">Active Lead MM (F393sG5z)</div>' +
          '<div class="kpi-val mono">' + (al.balanceSol ?? 0).toFixed(2) + ' SOL ' + fmtDelta(al.deltaSol) + '</div>' +
          '<div class="kpi-sub">Aktivitas 30m: <strong>' + (al.txs30m ?? 0) + ' tx</strong> · Idle: ' + (al.idleMinutes ?? '-') + ' menit</div></div>' +
        '<div class="kpi"><div class="kpi-label">Chokepoint Relayer (GWMHifiB)</div>' +
          '<div class="kpi-val mono">' + (pr.solFlow30m ?? 0).toFixed(1) + ' SOL <span style="font-size:0.8rem; color:var(--muted);">/ 30m</span></div>' +
          '<div class="kpi-sub">2h Flow: <strong>' + (pr.solFlow2h ?? 0).toFixed(1) + ' SOL</strong> · Tx 30m: ' + (pr.txs30m ?? 0) + '</div></div>' +
        '<div class="kpi"><div class="kpi-label">Bundler Volume Army (2-SOL)</div>' +
          '<div class="kpi-val mono">' + (bd.activeReadyCount ?? 0) + ' / ' + (bd.totalTracked ?? 0) + ' <span style="font-size:0.8rem; color:var(--muted);">siap</span></div>' +
          '<div class="kpi-sub">Loaded ≥1.5 SOL: <strong>' + (bd.loaded2SolCount ?? 0) + '</strong> · Total Kas Army: ' + (bd.totalSol ?? 0) + ' SOL</div></div>';

      // Tier 1: Devs (show recent gens 4..N prominently, collapse 1-3 cleanly)
      const devs = (s.devs || []).slice().reverse();
      document.getElementById('tier-devs').innerHTML = devs.map(d => {
        const isActive = d.addr === ad.addr;
        const cls = isActive ? 'active-dev' : (d.status === 'DORMANT' ? 'dormant' : '');
        return '<div class="node-card ' + cls + '">' +
          '<div class="node-top"><span class="node-title">🛠️ ' + d.label + '</span>' + statusBadge(d.status) + '</div>' +
          '<div class="node-addr mono">' + shortAddr(d.addr) + ' · ' + gmgnLink(d.addr) + '</div>' +
          '<div class="node-metrics mono"><span>💰 <strong>' + d.balanceSol.toFixed(2) + ' SOL</strong></span>' +
            '<span>🚀 30m: ' + d.launches30m + '</span><span>⏱️ ' + (d.idleMinutes ?? '-') + 'm lalu</span></div>' +
          '<div class="node-note">' + (d.note || '') + '</div>' +
        '</div>';
      }).join('');

      document.getElementById('handoff-strip').innerHTML =
        '<strong style="color:#94a3b8;">Rantai Estafet Dev:</strong> ' +
        (s.handoffs || []).map(h =>
          '<span class="handoff-chip mono">' + shortAddr(h.fromDev) + ' → [' + shortAddr(h.relayer) + '] → <strong>' +
          shortAddr(h.toDev) + '</strong> (' + h.sol + ' SOL · ' + (h.timeWib || '').slice(5, 16) + ')</span>'
        ).join('');

      // Tier 2: Relayers
      document.getElementById('tier-relayers').innerHTML = (s.relayers || []).map(r => {
        const isMain = r.role === 'LEAD_RELAYER';
        return '<div class="node-card ' + (isMain ? 'chokepoint' : 'dormant') + '" style="max-width:none;">' +
          '<div class="node-top"><span class="node-title">🔀 ' + r.label + '</span>' + statusBadge(r.status) + '</div>' +
          '<div class="node-addr mono">' + r.addr + ' · ' + gmgnLink(r.addr) + ' · ' + solscanLink(r.addr) + '</div>' +
          '<div class="node-metrics mono"><span>⚡ Flow 30m: <strong>' + r.solFlow30m + ' SOL</strong> (' + r.txs30m + ' tx)</span>' +
            '<span>2h: <strong>' + r.solFlow2h + ' SOL</strong></span><span>Last: ' + r.lastTxWib + '</span></div>' +
          '<div class="node-note">' + (r.note || '') + '</div>' +
        '</div>';
      }).join('');

      // Tier 3: Leads
      document.getElementById('tier-leads').innerHTML = (s.leads || []).map(l => {
        const cls = l.role === 'ACTIVE_LEAD' ? 'active-lead' : (l.role === 'DEMOTED_EX_WHALE' ? 'demoted' : 'chokepoint');
        const mintsHtml = (l.recentMints || []).length
          ? 'Token terbaru: ' + l.recentMints.map(m => tokenLink(m.mint)).join(', ')
          : 'Belum ada token baru di sample terakhir';
        return '<div class="node-card ' + cls + '" style="max-width:none;">' +
          '<div class="node-top"><span class="node-title">🌟 ' + l.label + '</span>' + statusBadge(l.status) + '</div>' +
          '<div class="node-addr mono">' + l.addr + ' · ' + gmgnLink(l.addr) + ' · ' + solscanLink(l.addr) + '</div>' +
          '<div class="node-metrics mono"><span>💰 <strong>' + l.balanceSol.toFixed(2) + ' SOL</strong></span>' +
            '<span>📊 30m: <strong>' + l.txs30m + ' tx</strong> (2h: ' + l.txs2h + ')</span>' +
            '<span>💉 Suntikan 30m: <strong>' + l.fundingSol30m + ' SOL</strong></span>' +
            '<span>⏱️ Idle: ' + (l.idleMinutes ?? '-') + 'm</span></div>' +
          '<div class="node-note">' + mintsHtml + ' · ' + (l.note || '') + '</div>' +
        '</div>';
      }).join('');

      // Tier 4: Bundlers
      document.getElementById('bundler-tier-title').textContent =
        'TIER 4 · BUNDLER VOLUME ARMY (' + (bd.activeReadyCount ?? 0) + ' Siap / ' + (bd.totalTracked ?? 0) + ' Terlacak · Total ' + (bd.totalSol ?? 0) + ' SOL)';
      renderBundlers(s.bundlers || []);

      // Recent Relayer Flows
      const flows = s.recentRelayerFlows || [];
      document.getElementById('tbody-flows').innerHTML = flows.length
        ? flows.map(f =>
            '<tr>' +
              '<td class="mono">' + (f.timeWib || '').slice(5) + '</td>' +
              '<td class="mono">' + shortAddr(f.fromDev) + '</td>' +
              '<td class="mono" style="color:#22d3ee;">' + shortAddr(f.relayer) + '</td>' +
              '<td class="mono"><strong>' + shortAddr(f.toLead) + '</strong> ' + gmgnLink(f.toLead) + '</td>' +
              '<td class="mono pos">' + f.sol.toFixed(2) + ' SOL</td>' +
            '</tr>'
          ).join('')
        : '<tr><td colspan="5" style="color:var(--muted); text-align:center;">Belum ada arus dana relayer.</td></tr>';

      // 30-Minute History Table
      const hist = data.history || [];
      document.getElementById('tbody-history').innerHTML = hist.length
        ? hist.map(h =>
            '<tr>' +
              '<td class="mono">' + (h.timeWib || '').slice(5, 16) + '</td>' +
              '<td>' + statusBadge(h.shiftStatus) + '</td>' +
              '<td class="mono">' + shortAddr(h.activeDevAddr) + ' · <strong>' + h.activeDevSol.toFixed(1) + '</strong> ' + fmtDelta(h.deltaDevSol) + '</td>' +
              '<td class="mono">' + h.activeLeadSol.toFixed(1) + ' SOL · <strong>' + h.leadTxs30m + ' tx</strong></td>' +
              '<td class="mono">' + h.relayerFlowSol30m.toFixed(1) + ' SOL</td>' +
              '<td class="mono">' + h.launches30m + ' / ' + h.lpRemoves30m + '</td>' +
              '<td class="mono">' + h.bundlerActiveCount + '/' + h.bundlerTotal + ' (' + h.bundlerTotalSol + ' SOL)</td>' +
            '</tr>'
          ).join('')
        : '<tr><td colspan="7" style="color:var(--muted); text-align:center;">Belum ada snapshot 30 menit.</td></tr>';
    }

    function getApiUrl(endpoint) {
      let p = window.location.pathname;
      while (p.endsWith('/')) p = p.slice(0, -1);
      return (p || '') + endpoint;
    }

    async function fetchState() {
      try {
        const res = await fetch(getApiUrl('/api/state'));
        const data = await res.json();
        if (data.ok) renderAll(data);
      } catch (e) {
        console.error('Fetch state failed:', e);
      }
    }

    async function triggerManualScan() {
      const btn = document.getElementById('btn-scan');
      btn.disabled = true;
      btn.textContent = '⏳ Memulai Scan...';
      try {
        await fetch(getApiUrl('/api/scan'), { method: 'POST' });
        setTimeout(fetchState, 2000);
        setTimeout(fetchState, 6000);
        setTimeout(fetchState, 11000);
      } catch (e) {
        btn.disabled = false;
      }
    }

    function updateCountdown() {
      if (!latestData?.nextScheduledScanAt) return;
      const diff = Math.max(0, Math.floor((latestData.nextScheduledScanAt - Date.now()) / 1000));
      const m = String(Math.floor(diff / 60)).padStart(2, '0');
      const s = String(diff % 60).padStart(2, '0');
      document.getElementById('countdown-pill').textContent = 'Next 30m scan: ' + m + ':' + s;
    }

    fetchState();
    setInterval(fetchState, 15000);
    setInterval(updateCountdown, 1000);
  </script>
</body>
</html>`;
}
