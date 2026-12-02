#!/usr/bin/env node
/**
 * Standalone Syndicate Hierarchy & Rotation Intelligence Dashboard (Port 4194)
 *
 * Completely isolated from trading workers & Chrome CDP.
 * Runs an automatic on-chain hierarchy check every 30 minutes to analyze
 * Dev -> Relayer -> Lead MM -> Bundler Army movements and detect rotations early.
 */

import http from 'node:http';
import { buildDevDiscovery } from './syndicate-dev-discovery.mjs';
import { dashboardStyles, dashboardClient, workspaceNav, connectionStrip } from './dashboard-ui.mjs';
import { existsSync, readFileSync } from 'node:fs';
import {
  STATE_FILE,
  HISTORY_FILE,
  KNOWN_CEX_WALLETS,
  runHierarchyScan,
  fmtWib,
} from './syndicate-hierarchy-scanner.mjs';
import {
  getRecentTokens,
  analyzeTokenTimeline,
} from './syndicate-token-timeline.mjs';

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
    const devDiscovery = buildDevDiscovery(state, safeReadHistory(Number.MAX_SAFE_INTEGER), KNOWN_CEX_WALLETS);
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
        devDiscovery,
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

  if (url.pathname === '/api/recent-tokens' || url.pathname.endsWith('/api/recent-tokens')) {
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || 40)));
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ ok: true, tokens: getRecentTokens(limit) }));
    return;
  }

  if (url.pathname === '/api/token-timeline' || url.pathname.endsWith('/api/token-timeline')) {
    const mint = (url.searchParams.get('mint') || '').trim();
    const forceRefresh = url.searchParams.get('refresh') === '1';
    if (!mint) {
      res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ ok: false, error: 'Parameter mint wajib diisi' }));
      return;
    }
    try {
      const timeline = await analyzeTokenTimeline(mint, { forceRefresh });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ ok: true, timeline }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ ok: false, error: String(err?.message || err) }));
    }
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
  <title>Radar Sindikat · Trading Workspace</title>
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
    ${dashboardStyles}
    .radar-brief { display:grid; grid-template-columns:minmax(0,1.8fr) minmax(220px,1fr); gap:24px; padding:24px; background:linear-gradient(120deg,#18383b,#13212e); border:1px solid #355756; border-radius:16px; margin-bottom:20px; }
    .radar-brief h2 { font-size:1.35rem; letter-spacing:-.02em; margin-bottom:8px; }
    .radar-brief p { color:#b3c9d2; font-size:.85rem; line-height:1.8; }
    .scan-caption { border-left:1px solid #355756; padding-left:24px; display:flex; flex-direction:column; justify-content:center; gap:6px; }
    .scan-caption strong { font-size:1rem; color:#dcebf0; }
    .radar-mini-nav { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:20px; }
    .radar-mini-nav a { color:#b5d8de; border:1px solid #314b59; border-radius:8px; padding:8px 12px; font-size:.78rem; text-decoration:none; }
    .kpi-grid { grid-template-columns:repeat(4,minmax(0,1fr)); gap:14px; }
    .kpi, .kpi-card { background:#13222f; border-radius:14px; padding:18px; }
    .kpi-label { color:var(--muted); text-transform:none; letter-spacing:0; font-size:.77rem; }
    .kpi-val { font-size:1.5rem; margin:8px 0; }
    .kpi-val .pos, .kpi-val .neg { display:inline-block; font-size:.8rem; }
    .kpi-sub { font-size:.75rem; line-height:1.7; }
    .tier-block { padding:18px; background:#111f2b; }
    .tier-header { font-size:.77rem; letter-spacing:0; text-transform:none; gap:12px; }
    .tier-header > .mono { font-family:inherit; font-size:.74rem; }
    .tier-arrow { color:#8aa8b8; padding:12px; font-size:.75rem; font-weight:500; letter-spacing:0; }
    .node-row { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr)); }
    .node-card { max-width:none; background:#142632; padding:16px; border-radius:12px; gap:8px; }
    .node-card.dormant { opacity:.8; }
    .node-addr { overflow-wrap:anywhere; }
    .node-note { font-size:.75rem; line-height:1.7; }
    .node-title { font-size:.86rem; }
    .wallet-history { margin-top:14px; }
    .discovery-stats { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:10px; margin:16px 0; }
    .discovery-stat { background:#152936; border:1px solid #2b4653; border-radius:10px; padding:14px; }
    .discovery-stat strong { display:block; font-size:1.45rem; color:#b3e8db; }
    .discovery-stat span { font-size:.73rem; color:var(--muted); }
    .discovery-note { border-left:3px solid #d5ae6c; padding:10px 14px; background:#302c202e; color:#d8c8a7; font-size:.78rem; line-height:1.7; margin-bottom:12px; }
    .registry-address { overflow-wrap:anywhere; font-size:.72rem; color:var(--muted); }
    .registry-address summary { cursor:pointer; }
    .registry-note { color:var(--muted); font-size:.73rem; margin-top:5px; line-height:1.65; }
    #dev-discovery-table td { vertical-align:top; }
    .node-card.archived-dev { border-color:#6c593c; }
    @media(max-width:768px) {
      .discovery-stats { grid-template-columns:repeat(2,minmax(0,1fr)); }
      #tbody-dev-discovery > tr > td:first-child, #tbody-dev-discovery > tr > td:nth-child(2), #tbody-dev-discovery > tr > td:nth-child(4) { grid-column:1/-1; }
    }
    .wallet-history > summary { cursor:pointer; color:var(--muted); font-size:.78rem; padding:8px 0; }
    .wallet-history .node-row { margin-top:12px; }
    .alerts-wrap details > summary { cursor:pointer; color:var(--muted); padding:12px; font-size:.8rem; }
    .alerts-wrap details .alert-box { margin-top:8px; }
    .badge { white-space:normal; }
    @media(max-width:1100px) { .kpi-grid { grid-template-columns:repeat(2,minmax(0,1fr)); } }
    @media(max-width:768px) {
      .radar-brief { grid-template-columns:minmax(0,1fr); padding:18px; gap:16px; }
      .scan-caption { border-left:0; border-top:1px solid #355756; padding:14px 0 0; }
      .header-actions { gap:8px; width:100%; }
      .header-actions .btn { flex:1; justify-content:center; }
      .kpi-grid { grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px; }
      .kpi { padding:14px; }
      .kpi-val { font-size:1.25rem; }
      .kpi-sub { font-size:.72rem; }
      .tier-block { padding:12px; }
      .tier-header { gap:8px; }
      .tier-header .filter-tabs { width:100%; }
      .node-row { grid-template-columns:minmax(0,1fr); }
      .node-card { width:100%; }
      .node-metrics { gap:8px; font-size:.76rem; }
      .table-wrap { max-height:none !important; overflow-y:visible !important; }
      .table-wrap .responsive-cards > tbody { padding:0; }
      .tier-header .ftab { font-size:.72rem; padding:8px; }
      #tbody-bundlers > tr > td:first-child, #tbody-token-timeline > tr > td:nth-child(4) { grid-column:1/-1; }
      #token-investigation .section-head > div:last-child { width:100%; }
      #token-select, #token-mint-input { width:100% !important; max-width:100% !important; }
      #btn-analyze-token { flex:1; justify-content:center; }
      .section-title { display:block; }
    }
  </style>
</head>
<body>
  <div class="container">
    ${workspaceNav('s')}
    <div class="header">
      <div>
        <span class="eyebrow">TRADING WORKSPACE / 02</span><h1>Radar Sindikat</h1>
        <div class="subtitle">Ikuti aliran dana, pergantian creator, dan aktivitas wallet. Data berupa snapshot scan on-chain, terpisah dari worker trading.</div>
      </div>
      <div class="header-actions">
        <span id="shift-pill" class="pill off"><span class="dot"></span> Loading...</span>
        <span id="countdown-pill" class="pill mono">Next 30m scan: --:--</span>
        <button id="btn-scan" class="btn" onclick="triggerManualScan()">🔄 Scan Sekarang</button>
      </div>
    </div>

    ${connectionStrip}
    <section class="radar-brief" id="radar-overview" aria-label="Ringkasan pengamatan">
      <div><span class="eyebrow">PENGAMATAN TERAKHIR</span><h2 id="radar-headline">Memuat aktivitas sindikat…</h2><p id="radar-narrative">Mengambil snapshot wallet dan aktivitas 30 menit terakhir.</p></div>
      <div class="scan-caption"><span class="quiet">Snapshot terakhir · WIB</span><strong id="scan-time">—</strong><span class="quiet" id="scan-cadence">Scan otomatis setiap 30 menit</span><span class="quiet">Angka aktivitas mengacu pada waktu snapshot.</span></div>
    </section>
    <div class="radar-mini-nav"><a href="#dev-discovery-section">Auto-deteksi dev ↓</a><a href="#hierarchy-map">Peta wallet ↓</a><a href="#bundler-section">Bundler ↓</a><a href="#funding-history">Aliran dana ↓</a><a href="#token-investigation">Telusuri token ↓</a></div>
    <div id="alerts-wrap" class="alerts-wrap"></div>

    <div class="kpi-grid" id="kpi-grid">
      <div class="kpi"><div class="kpi-label">Memuat data on-chain...</div><div class="kpi-val">--</div></div>
    </div>

    <section class="section" id="dev-discovery-section" aria-labelledby="dev-discovery-title">
      <div class="section-head"><div><h2 class="section-title" id="dev-discovery-title">Auto-deteksi & rotasi dev</h2><div class="section-hint">Dev yang pernah terdeteksi tetap terlihat bersama status pemantauan dan catatan sumber dananya.</div></div><span class="pill" id="dev-discovery-total">Memuat riwayat…</span></div>
      <div class="discovery-note" id="dev-discovery-summary">Memuat dev aktif dan kandidat terakhir…</div>
      <div class="discovery-stats" id="dev-discovery-counts"></div>
      <div class="filter-toolbar">
        <label class="filter-field">Cari dev atau wallet<input type="search" id="dev-discovery-search" placeholder="Dev 23, Dev 24, atau alamat wallet…" oninput="filterDevDiscovery()"></label>
        <label class="filter-field narrow">Status pemantauan<select id="dev-discovery-filter" onchange="filterDevDiscovery()"><option value="all">Semua yang tercatat</option><option value="current">Masuk daftar scan</option><option value="history">Hanya di arsip</option><option value="excluded">Tersaring / perlu verifikasi</option></select></label>
      </div>
      <div class="table-wrap"><table class="responsive-cards" id="dev-discovery-table"><thead><tr><th>Dev & wallet</th><th>Pemantauan</th><th>Aktivitas terakhir</th><th>Catatan handoff</th><th>Pertama tercatat · WIB</th><th>Telusuri</th></tr></thead><tbody id="tbody-dev-discovery"><tr><td colspan="6">Memuat riwayat dev…</td></tr></tbody></table></div>
      <div class="history-footer"><span id="dev-discovery-visible"></span><button class="btn secondary" id="dev-discovery-more" onclick="showMoreDevDiscovery()" hidden>Tampilkan 10 wallet lagi ↓</button></div>
      <p class="quiet">Auto-Detected menandai riwayat penemuan kandidat. Status aktivitas mengacu pada snapshot terakhir; kandidat arsip belum otomatis masuk daftar worker trading. Alamat wallet menjadi identitas utama karena nomor Dev pada arsip lama bisa berulang.</p>
    </section>

    <!-- HIERARCHY TREE -->
    <div class="section" id="hierarchy-map">
      <div class="section-head">
        <div class="section-title">Peta wallet & aliran modal</div>
        <div class="section-hint" id="last-scan-meta">Last scan: -</div>
      </div>

      <!-- TIER 1: DEVS -->
      <div class="tier-block">
        <div class="tier-header" style="color:#34d399;">
          <span>01 / Creator · sumber modal</span>
          <span class="mono" style="color:var(--muted); font-weight:600;">Pantau transfer ≥100 SOL keluar untuk deteksi Dev 9+</span>
        </div>
        <div class="node-row" id="tier-devs"></div>
        <details class="wallet-history"><summary id="dev-history-summary">Lihat creator lainnya</summary><div class="node-row" id="tier-dev-history"></div></details>
        <details class="wallet-history"><summary>Riwayat perpindahan modal creator</summary><div class="handoff-strip" id="handoff-strip"></div></details>
      </div>

      <div class="tier-arrow">⬇ Suntikan Modal 26–50 SOL per Launch melewati Chokepoint Relayer ⬇</div>

      <!-- TIER 2: RELAYERS -->
      <div class="tier-block">
        <div class="tier-header" style="color:#22d3ee;">
          <span>02 / Relayer · penghubung dana</span>
          <span class="mono" style="color:var(--muted); font-weight:600;">Jika GWMHifiB kirim ≥15 SOL ke alamat baru → ALERT CRITICAL</span>
        </div>
        <div class="node-row" id="tier-relayers"></div>
      </div>

      <div class="tier-arrow">⬇ Eksekutor Utama (Anchor Buy 40–50 SOL) vs Ex-Whale Turun Kasta ⬇</div>

      <!-- TIER 3: LEADS -->
      <div class="tier-block">
        <div class="tier-header" style="color:#d8b4fe;">
          <span>03 / Lead & whale · aktivitas perdagangan</span>
          <span class="mono" style="color:var(--muted); font-weight:600;">Pergerakan 30m terakhir & token terbaru yang disentuh</span>
        </div>
        <div class="node-row" id="tier-leads"></div>
      </div>

      <div class="tier-arrow">⬇ Pasukan Pendamping Volume (Distribusi Batch 2.00 SOL langsung dari Dev Aktif) ⬇</div>

      <!-- TIER 4: BUNDLER ARMY -->
      <div class="tier-block" id="bundler-section">
        <div class="tier-header" style="color:#fbbf24;">
          <span id="bundler-tier-title">TIER 4 · BUNDLER VOLUME ARMY (POLA 2.00 SOL)</span>
          <div class="filter-tabs">
            <button class="ftab active" onclick="setBundlerFilter('READY', this)">Saldo ≥0.3 SOL</button>
            <button class="ftab" onclick="setBundlerFilter('CORE', this)">Core</button>
            <button class="ftab" onclick="setBundlerFilter('BATCH_2SOL', this)">Batch 2-SOL Baru</button>
            <button class="ftab" onclick="setBundlerFilter('ALL', this)">Semua</button>
          </div>
        </div>
        <div class="filter-toolbar"><label class="filter-field">Cari wallet bundler<input id="bundler-search" type="search" placeholder="Alamat wallet, label, atau sumber dana…" oninput="filterBundlerSearch()"></label><span class="quiet" id="bundler-count"></span></div>
        <div class="table-wrap" style="max-height: 330px; overflow-y: auto;">
          <table class="responsive-cards">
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
        <div class="history-footer"><button type="button" class="btn secondary" id="bundler-more" onclick="showMoreBundlers()" hidden>Tampilkan 20 wallet lagi ↓</button></div>
      </div>
    </div>

    <!-- TWO COLUMNS: RELAYER FLOWS & 30-MIN TIMELINE -->
    <div class="grid-2" id="funding-history">
      <div class="section">
        <div class="section-head">
          <div class="section-title">Aliran dana terbaru</div>
          <div class="section-hint">Dev → Relayer → Lead MM</div>
        </div>
        <div class="table-wrap" style="max-height: 380px; overflow-y: auto;">
          <table class="responsive-cards">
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
          <div class="section-title">Riwayat snapshot</div>
          <div class="section-hint">Perubahan antar-scan · WIB</div>
        </div>
        <div class="table-wrap" style="max-height: 380px; overflow-y: auto;">
          <table class="responsive-cards">
            <thead>
              <tr>
                <th>Scan (WIB)</th>
                <th>Shift</th>
                <th>Dev Aktif (SOL / Δ)</th>
                <th>Lead (SOL / 30m Tx)</th>
                <th>Flow 30m</th>
                <th>Launch / Pull</th>
                <th>Bundler ≥0.3 SOL</th>
              </tr>
            </thead>
            <tbody id="tbody-history"></tbody>
          </table>
        </div>
        <div class="history-footer"><span id="snapshot-count"></span><button type="button" class="btn secondary" id="snapshot-more" onclick="showMoreSnapshots()" hidden>Muat 8 snapshot lagi ↓</button></div>
      </div>
    </div>
    <!-- PER-TOKEN SYNDICATE HIERARCHY & TIMELINE -->
    <div class="section" id="token-investigation" style="margin-top: 20px;">
      <div class="section-head" style="flex-wrap: wrap; gap: 10px;">
        <div>
          <div class="section-title">Telusuri aktivitas token</div>
          <div class="section-hint">Lacak jam masuk Dev, Lead MM &amp; Bundler beserta jumlah SOL on-chain per 1 token</div>
        </div>
        <div style="display:flex; flex-wrap:wrap; gap:8px; align-items:center;">
          <select id="token-select" aria-label="Pilih token terbaru" onchange="onSelectRecentToken()" style="background:#0f172a; color:#f1f5f9; border:1px solid #334155; border-radius:8px; padding:7px 10px; font-size:0.8rem; max-width:260px;">
            <option value="">-- Pilih Token Terbaru --</option>
          </select>
          <input id="token-mint-input" aria-label="Alamat mint token" type="text" placeholder="Atau paste Mint Address..." class="mono" style="background:#0f172a; color:#f1f5f9; border:1px solid #334155; border-radius:8px; padding:7px 10px; font-size:0.8rem; width:240px;" />
          <button class="btn" id="btn-analyze-token" onclick="analyzeSelectedToken(false)">🔍 Analisa Token</button>
          <button class="btn secondary" id="btn-refresh-token" onclick="analyzeSelectedToken(true)" title="Scan ulang RPC tanpa cache" aria-label="Muat ulang analisis token">🔄</button>
        </div>
      </div>

      <div id="token-timeline-status" style="color:var(--muted); font-size:0.84rem; margin-bottom:10px;">
        Pilih token dari dropdown atau paste mint address lalu klik <strong>Analisa Token</strong> untuk melihat timeline Lead &amp; Bundler.
      </div>

      <div id="token-kpi-strip" class="kpi-grid" style="display:none; margin-bottom:14px;"></div>

      <div id="token-filter-bar" style="display:none; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:10px;">
        <div class="filter-tabs">
          <button class="ftab active" onclick="setTokenFilter('ALL', this)">Semua</button>
          <button class="ftab" onclick="setTokenFilter('BOT', this)">🤖 Bot Kita</button>
          <button class="ftab" onclick="setTokenFilter('DEV_LEAD', this)">Dev &amp; Lead MM</button>
          <button class="ftab" onclick="setTokenFilter('BUNDLER', this)">Bundler Masuk</button>
          <button class="ftab" onclick="setTokenFilter('BIG', this)">&ge; 1 SOL</button>
        </div>
        <div id="token-timeline-meta" class="mono" style="font-size:0.78rem; color:var(--muted);"></div>
      </div>

      <div id="token-timeline-wrap" class="table-wrap" style="display:none; max-height: 440px; overflow-y: auto;">
        <table class="responsive-cards">
          <thead>
            <tr>
              <th>Waktu (WIB)</th>
              <th>+Detik</th>
              <th>Tier / Role</th>
              <th>Wallet / Label</th>
              <th>Aksi</th>
              <th>Jumlah SOL</th>
              <th>Token Delta</th>
              <th>Tx</th>
            </tr>
          </thead>
          <tbody id="tbody-token-timeline"></tbody>
        </table>
      </div>
    </div>
    <p class="footer-note">Radar Sindikat · Saldo ≥0.3 SOL menunjukkan kapasitas wallet pada snapshot; label ini tidak menjamin wallet akan membeli. Penarikan LP perlu diperiksa per token.</p>
  </div>

  <nav class="mobile-dock" aria-label="Navigasi cepat"><a href="#radar-overview" aria-current="page">Ringkasan</a><a href="#dev-discovery-section">Dev</a><a href="#token-investigation">Token</a><a href="/x">Trading ↗</a></nav>
  <script>
    ${dashboardClient}
    function escapeHtml(v) { return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
    let bundlerLimit = 20;
    let snapshotLimit = 8;
    let devDiscoveryLimit = 10;
    function filterDevDiscovery() { devDiscoveryLimit = 10; if (latestData) renderDevDiscovery(latestData); }
    function showMoreDevDiscovery() { devDiscoveryLimit += 10; if (latestData) renderDevDiscovery(latestData); }
    let radarConnected = false;
    function showMoreSnapshots() { snapshotLimit += 8; if (latestData) renderAll(latestData); }
    function filterBundlerSearch() { bundlerLimit = 20; if (latestData?.state) renderBundlers(latestData.state.bundlers || []); }
    function showMoreBundlers() { bundlerLimit += 20; if (latestData?.state) renderBundlers(latestData.state.bundlers || []); }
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
        DORMANT: ['b-slate', 'Tidak aktif'],
        NO_DATA: ['b-amber', 'Data transaksi belum tersedia'],
        HISTORICAL_ONLY: ['b-amber', 'Di arsip'],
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
      bundlerLimit = 20;
      document.querySelectorAll('#bundler-section .ftab').forEach(b => b.classList.remove('active'));
      if (btn) btn.classList.add('active');
      if (latestData?.state) renderBundlers(latestData.state.bundlers || []);
    }

    function renderBundlers(bundlers) {
      let list = bundlers;
      if (bundlerFilter === 'READY') list = bundlers.filter(b => b.balanceSol >= 0.3);
      else if (bundlerFilter === 'CORE') list = bundlers.filter(b => b.tier === 'CORE');
      else if (bundlerFilter === 'BATCH_2SOL') list = bundlers.filter(b => b.tier === 'BATCH_2SOL');

      const query = document.getElementById('bundler-search').value.trim().toLowerCase();
      if (query) list = list.filter(b => [b.addr, b.label, b.fundedByDev].some(v => String(v || '').toLowerCase().includes(query)));
      document.getElementById('bundler-count').textContent = Math.min(bundlerLimit, list.length) + ' dari ' + list.length + ' wallet sesuai filter';
      document.getElementById('bundler-more').hidden = list.length <= bundlerLimit;
      list = list.slice(0, bundlerLimit);
      const tbody = document.getElementById('tbody-bundlers');
      if (!list.length) {
        tbody.innerHTML = '<tr><td colspan="6" style="color:var(--muted); text-align:center;">Tidak ada bundler pada filter ini.</td></tr>';
        return;
      }
      tbody.innerHTML = list.map(b =>
        '<tr>' +
          '<td class="mono"><strong>' + shortAddr(b.addr) + '</strong> <span style="color:var(--muted); font-size:0.72rem;">' + escapeHtml(b.label || '') + '</span></td>' +
          '<td><span class="badge ' + (b.tier === 'CORE' ? 'b-purple' : 'b-amber') + '">' + b.tier + '</span></td>' +
          '<td class="mono" style="font-weight:700;">' + b.balanceSol.toFixed(3) + ' SOL</td>' +
          '<td>' + statusBadge(b.status) + '</td>' +
          '<td class="mono">' + (b.fundedByDev ? shortAddr(b.fundedByDev) + (b.lastFundedWib ? ' (' + b.lastFundedWib.slice(11, 16) + ')' : '') : '-') + '</td>' +
          '<td>' + gmgnLink(b.addr) + ' · ' + solscanLink(b.addr) + '</td>' +
        '</tr>'
      ).join('');
      enhanceDashboardTables();
    }

    function renderRadarConnection(data) {
      if (!data.state) {
        dashboardConnection(data.lastScanError ? 'bad' : 'waiting', data.lastScanError ? 'Scan gagal; belum ada snapshot yang dapat ditampilkan. Coba scan kembali.' : 'Menunggu snapshot pertama. Data akan muncul setelah scan selesai.');
        return;
      }
      const age = Math.max(0, Math.floor((Date.now() - Number(data.state.updatedAtMs || 0)) / 60000));
      const stale = !data.state.updatedAtMs || age > (data.scanIntervalMinutes || 30) + 5;
      dashboardConnection(data.lastScanError || stale ? 'bad' : 'good',
        (data.isScanning ? 'Scan sedang berjalan · ' : '') + (data.lastScanError ? 'Scan terakhir gagal · ' : '') +
        'Snapshot ' + (data.state.updatedAtMs ? age + ' menit lalu' : 'tanpa waktu pencatatan') +
        ' · Interval scan ' + (data.scanIntervalMinutes || 30) + ' menit' + (stale ? ' · Data terlambat, perlu diperiksa' : ''));
    }

    function devTime(ms) {
      return ms ? new Date(ms).toLocaleString('id-ID', { timeZone:'Asia/Jakarta', day:'2-digit', month:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false }) + ' WIB' : 'Belum tercatat';
    }
    function devMonitoring(row) {
      const labels = { IN_CURRENT_SCAN:'Masuk daftar scan', HISTORICAL_ONLY:'Di arsip · belum masuk scan', EXCLUDED_CEX:'Tersaring · alamat CEX', EXCLUDED_CEX_SOURCE:'Sumber CEX · perlu verifikasi', EXCLUDED_HIGH_BALANCE:'Saldo besar · perlu verifikasi' };
      const cls = row.monitoring === 'IN_CURRENT_SCAN' ? 'b-cyan' : 'b-amber';
      return '<span class="badge ' + cls + '">' + escapeHtml(labels[row.monitoring] || 'Belum diverifikasi') + '</span>';
    }
    function renderDevDiscovery(data) {
      const discovery = data.devDiscovery || { rows:[], counts:{} };
      const counts = discovery.counts;
      const rows = discovery.rows;
      const active = discovery.activeDev;
      const last = discovery.latestKnownDev;
      document.getElementById('dev-discovery-total').textContent = rows.length + ' wallet tercatat';
      document.getElementById('dev-discovery-summary').textContent =
        (active ? 'Aktivitas dev terkonfirmasi pada ' + active.label + ' (' + devTime(active.lastTxMs) + '). ' : 'Belum ada aktivitas dev yang terkonfirmasi dalam 30 menit terakhir pada data scan. ') +
        (last ? 'Kandidat terakhir yang diketahui: ' + last.label + ' · ' + devTime(last.discoveryAtMs) + '.' : 'Belum ada kandidat historis yang tercatat.');
      const stat = (value, label) => '<div class="discovery-stat"><strong>' + value + '</strong><span>' + label + '</span></div>';
      document.getElementById('dev-discovery-counts').innerHTML = stat(counts.active || 0,'Dev dengan aktivitas ≤30m') + stat(counts.inCurrentScan || 0,'Masuk daftar scan') + stat(counts.historicalOnly || 0,'Hanya di arsip') + stat(counts.excluded || 0,'Tersaring / perlu verifikasi');
      const query = document.getElementById('dev-discovery-search').value.trim().toLowerCase();
      const filter = document.getElementById('dev-discovery-filter').value;
      const filtered = rows.filter(row => {
        if (filter === 'current' && row.monitoring !== 'IN_CURRENT_SCAN') return false;
        if (filter === 'history' && row.monitoring !== 'HISTORICAL_ONLY') return false;
        if (filter === 'excluded' && !row.monitoring.startsWith('EXCLUDED_')) return false;
        return !query || [row.addr,row.label,row.explanation,...row.funding.map(f=>f.fromDev)].some(v=>String(v || '').toLowerCase().includes(query));
      });
      const visible = filtered.slice(0,devDiscoveryLimit);
      document.getElementById('dev-discovery-visible').textContent = visible.length + ' dari ' + filtered.length + ' wallet sesuai filter';
      document.getElementById('dev-discovery-more').hidden = visible.length >= filtered.length;
      document.getElementById('tbody-dev-discovery').innerHTML = visible.length ? visible.map(row => {
        const funding = row.funding.map(f => {
          const from = rows.find(d=>d.addr===f.fromDev);
          return '<div><strong>' + Number(f.sol).toFixed(2) + ' SOL</strong> dari ' + escapeHtml(from?.displayLabel || from?.label || shortAddr(f.fromDev)) + '<span class="registry-note mono"> (' + escapeHtml(shortAddr(f.fromDev)) + ')</span>' +
            '<div class="registry-note">' + escapeHtml(f.timeWib || 'Waktu belum tercatat') + ' WIB' + (f.relayer && f.relayer !== 'direct' ? ' · via ' + escapeHtml(shortAddr(f.relayer)) : ' · langsung') + '</div></div>';
        }).join('<hr style="border:0;border-top:1px solid var(--border);margin:8px 0;">') || '<span class="quiet">Belum ada catatan handoff.</span>';
        const activity = row.activityConfirmed ? '<span class="badge b-green">Aktivitas ≤30m</span>' : statusBadge(row.status);
        return '<tr data-dev-address="' + escapeHtml(row.addr) + '"><td><strong>' + escapeHtml(row.displayLabel || row.label) + '</strong><details class="registry-address"><summary>' + escapeHtml(shortAddr(row.addr)) + '</summary>' + escapeHtml(row.addr) + '</details></td>' +
          '<td>' + devMonitoring(row) + '<div class="registry-note">' + escapeHtml(row.explanation) + '</div></td>' +
          '<td>' + activity + '<div class="registry-note">' + (row.lastTxMs ? devTime(row.lastTxMs) : 'Jam transaksi belum tersedia') + '</div></td>' +
          '<td>' + funding + '</td><td class="mono">' + devTime(row.discoveryAtMs) + '</td><td>' + gmgnLink(row.addr) + ' · ' + solscanLink(row.addr) + '</td></tr>';
      }).join('') : '<tr><td colspan="6" class="empty-state">Tidak ada wallet pada pencarian atau status ini.</td></tr>';
      enhanceDashboardTables();
    }

    function renderRadarBrief(data) {
      const state = data.state;
      renderRadarConnection(data);
      if (!state) {
        document.getElementById('radar-headline').textContent = 'Belum ada snapshot';
        document.getElementById('radar-narrative').textContent = 'Scan pertama perlu selesai sebelum aktivitas wallet dapat ditampilkan.';
        return;
      }
      const dev = data.devDiscovery?.activeDev?.current || null;
      const lastDev = data.devDiscovery?.latestKnownDev;
      const lead = state.summary?.activeLead || {};
      document.getElementById('radar-headline').textContent = state.shiftStatus === 'ON_SHIFT_LIVE' ? 'Aktivitas sindikat terpantau' : state.shiftStatus === 'RECENTLY_ACTIVE' ? 'Aktif dalam 45 menit terakhir' : 'Aktivitas sedang sepi';
      document.getElementById('radar-narrative').textContent =
        (dev ? dev.label + ': ' + (dev.launches30m ?? 0) + ' peluncuran dan ' + (dev.lpRemoves30m ?? 0) + ' penarikan LP dalam 30 menit. ' : 'Aktivitas dev belum terkonfirmasi pada data scan. ' + (lastDev ? 'Kandidat terakhir dalam riwayat: ' + lastDev.label + '. ' : '')) + 'Lead mencatat ' + (lead.txs30m ?? 0) + ' transaksi dalam periode yang sama.';
      document.getElementById('scan-time').textContent = state.updatedAtWib || 'Belum diketahui';
      document.getElementById('scan-cadence').textContent = 'Scan otomatis setiap ' + (data.scanIntervalMinutes || 30) + ' menit · ' + (data.isScanning ? 'Memperbarui snapshot…' : 'Durasi scan terakhir ' + (Number(state.scanDurationMs || 0) / 1000).toFixed(1) + ' detik');
    }

    function renderAll(data) {
      latestData = data;
      const s = data.state;
      renderRadarBrief(data);

      const btn = document.getElementById('btn-scan');
      btn.disabled = !!data.isScanning;
      btn.textContent = data.isScanning ? '⏳ Scanning On-Chain...' : '🔄 Scan Sekarang';

      if (!s) {
        document.getElementById('alerts-wrap').innerHTML =
          '<div class="alert-box WARNING">⏳ Scan awal sedang berjalan di background, data akan muncul otomatis dalam beberapa detik...</div>';
        return;
      }

      renderDevDiscovery(data);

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
        const rank = { CRITICAL: 0, WARNING: 1, INFO: 2 };
        const alerts = s.alerts.slice().sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3));
        const banner = a => '<div class="alert-box ' + (a.severity === 'CRITICAL' ? 'CRITICAL' : 'WARNING') + '"><span>' + escapeHtml(a.message || a.code || 'Perubahan aktivitas terdeteksi') + '</span>' + (a.wallet ? gmgnLink(a.wallet) : '') + '</div>';
        aw.innerHTML = alerts.slice(0, 3).map(banner).join('') + (alerts.length > 3 ? '<details><summary>' + (alerts.length - 3) + ' pemberitahuan lainnya</summary>' + alerts.slice(3).map(banner).join('') + '</details>' : '');
      } else {
        aw.innerHTML = '<div class="alert-box OK">Tidak ada alert rotasi baru pada snapshot terakhir.</div>';
      }

      // KPIs
      const ad = data.devDiscovery?.activeDev?.current || {};
      const al = s.summary.activeLead || {};
      const pr = s.summary.primaryRelayer || {};
      const bd = s.summary.bundlers || {};
      document.getElementById('kpi-grid').innerHTML =
        '<div class="kpi"><div class="kpi-label">Aktivitas dev terkonfirmasi</div>' +
          '<div class="kpi-val mono">' + (ad.addr ? Number(ad.balanceSol ?? 0).toFixed(2) + ' SOL' : 'Belum ada') + '</div>' +
          '<div class="kpi-sub">' + (ad.addr ? escapeHtml(ad.label) + ' · Launch 30m: ' + (ad.launches30m ?? 0) : 'Data scan belum mengonfirmasi aktivitas dev dalam 30 menit terakhir.') + '</div></div>' +
        '<div class="kpi"><div class="kpi-label">Lead aktif (' + escapeHtml(shortAddr(al.addr)) + ')</div>' +
          '<div class="kpi-val mono">' + (al.balanceSol ?? 0).toFixed(2) + ' SOL ' + fmtDelta(al.deltaSol) + '</div>' +
          '<div class="kpi-sub">Aktivitas 30m: <strong>' + (al.txs30m ?? 0) + ' tx</strong> · Idle: ' + (al.idleMinutes ?? '-') + ' menit</div></div>' +
        '<div class="kpi"><div class="kpi-label">Aliran relayer</div>' +
          '<div class="kpi-val mono">' + (pr.solFlow30m ?? 0).toFixed(1) + ' SOL <span style="font-size:0.8rem; color:var(--muted);">/ 30m</span></div>' +
          '<div class="kpi-sub">2h Flow: <strong>' + (pr.solFlow2h ?? 0).toFixed(1) + ' SOL</strong> · Tx 30m: ' + (pr.txs30m ?? 0) + '</div></div>' +
        '<div class="kpi"><div class="kpi-label">Bundler bersaldo ≥0.3 SOL</div>' +
          '<div class="kpi-val mono">' + (bd.activeReadyCount ?? 0) + ' / ' + (bd.totalTracked ?? 0) + ' <span style="font-size:0.8rem; color:var(--muted);">wallet</span></div>' +
          '<div class="kpi-sub">Loaded ≥1.5 SOL: <strong>' + (bd.loaded2SolCount ?? 0) + '</strong> · Total saldo: ' + (bd.totalSol ?? 0) + ' SOL</div></div>';

      // Show the latest known candidates explicitly, including wallets dropped
      // from the live scan; historical balances are never presented as live cash.
      const devs = data.devDiscovery?.rows || [];
      const renderDev = d => {
        const cls = d.activityConfirmed ? 'active-dev' : d.inCurrentScan ? '' : 'archived-dev';
        const balance = d.balanceSol == null ? 'Saldo terkini belum tersedia' : Number(d.balanceSol).toFixed(4) + ' SOL · snapshot';
        const funding = d.funding[0];
        return '<div class="node-card ' + cls + '">' +
          '<div class="node-top"><span class="node-title">' + escapeHtml(d.displayLabel || d.label) + '</span>' + (d.activityConfirmed ? '<span class="badge b-green">Aktivitas ≤30m</span>' : statusBadge(d.status)) + '</div>' +
          '<div class="node-addr mono">' + escapeHtml(shortAddr(d.addr)) + ' · ' + gmgnLink(d.addr) + '</div>' +
          '<div>' + devMonitoring(d) + '</div><div class="node-metrics"><strong>' + balance + '</strong></div>' +
          '<div class="node-note">' + (funding ? 'Handoff ' + Number(funding.sol).toFixed(2) + ' SOL · ' + escapeHtml(funding.timeWib || '-') + ' WIB' : escapeHtml(d.explanation)) + '</div></div>';
      };
      const primary = devs.filter(d => !d.monitoring.startsWith('EXCLUDED_')).slice(0,3);
      document.getElementById('tier-devs').innerHTML = primary.map(renderDev).join('') || '<div class="quiet">Belum ada riwayat kandidat dev.</div>';
      const primaryKeys = new Set(primary.map(d=>d.addr));
      const otherDevs = devs.filter(d=>!primaryKeys.has(d.addr));
      document.getElementById('tier-dev-history').innerHTML = otherDevs.map(renderDev).join('');
      document.getElementById('dev-history-summary').textContent = 'Lihat ' + otherDevs.length + ' wallet dev / kandidat lainnya';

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
        '04 / Bundler · ' + (bd.activeReadyCount ?? 0) + ' bersaldo ≥0.3 SOL / ' + (bd.totalTracked ?? 0) + ' terlacak';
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
      const history = data.history || [];
      const hist = history.slice(0, snapshotLimit);
      document.getElementById('snapshot-count').textContent = hist.length + ' dari ' + history.length + ' snapshot';
      document.getElementById('snapshot-more').hidden = hist.length >= history.length;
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
      enhanceDashboardTables();
      updateCountdown();
    }

    function getApiUrl(endpoint) {
      let p = window.location.pathname;
      while (p.endsWith('/')) p = p.slice(0, -1);
      return (p || '') + endpoint;
    }

    async function fetchState() {
      try {
        const res = await fetch(getApiUrl('/api/state'));
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        if (!data.ok) throw new Error('Snapshot gagal dimuat');
        radarConnected = true;
        renderAll(data);
      } catch (e) {
        radarConnected = false;
        dashboardConnection('bad', 'Koneksi dashboard terputus. Snapshot terakhir tetap ditampilkan; mencoba kembali otomatis.');
        console.error('Fetch state failed:', e);
      }
    }

    async function triggerManualScan() {
      const btn = document.getElementById('btn-scan');
      btn.disabled = true;
      btn.textContent = '⏳ Memulai Scan...';
      try {
        const response = await fetch(getApiUrl('/api/scan'), { method: 'POST' });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        setTimeout(fetchState, 2000);
        setTimeout(fetchState, 6000);
        setTimeout(fetchState, 11000);
      } catch (e) {
        btn.disabled = false;
        btn.textContent = '🔄 Scan Sekarang';
        radarConnected = false;
        dashboardConnection('bad', 'Gagal memulai scan. Snapshot terakhir tetap ditampilkan; silakan coba kembali.');
      }
    }

    function updateCountdown() {
      if (!latestData?.nextScheduledScanAt) return;
      const diff = Math.max(0, Math.floor((latestData.nextScheduledScanAt - Date.now()) / 1000));
      const m = String(Math.floor(diff / 60)).padStart(2, '0');
      const s = String(diff % 60).padStart(2, '0');
      document.getElementById('countdown-pill').textContent = latestData.isScanning ? 'Scan sedang berjalan' : 'Scan berikutnya ' + m + ':' + s;
      if (radarConnected && latestData.state) renderRadarConnection(latestData);
    }

    let latestTokenTimeline = null;
    let tokenTimelineFilter = 'ALL';

    function setTokenFilter(f, el) {
      tokenTimelineFilter = f;
      document.querySelectorAll('#token-filter-bar .ftab').forEach(b => b.classList.remove('active'));
      if (el) el.classList.add('active');
      renderTokenTimelineTable();
    }

    function onSelectRecentToken() {
      const sel = document.getElementById('token-select');
      if (sel.value) {
        document.getElementById('token-mint-input').value = sel.value;
        analyzeSelectedToken(false);
      }
    }

    async function loadRecentTokens() {
      try {
        const res = await fetch(getApiUrl('/api/recent-tokens?limit=40'));
        const data = await res.json();
        if (!data.ok || !Array.isArray(data.tokens)) return;
        const sel = document.getElementById('token-select');
        const cur = sel.value;
        sel.innerHTML = '<option value="">-- Pilih Token Terbaru (' + data.tokens.length + ') --</option>' +
          data.tokens.map(t => {
            const tag = t.source === 'REAL_TRADE' ? '⚡REAL ' + (t.pnlPercent >= 0 ? '+' : '') + t.pnlPercent + '%'
              : t.source === 'TRADE' ? (t.pnlPercent >= 0 ? '+' : '') + t.pnlPercent + '%'
              : '⛔' + (t.exitReason || 'REJ');
            return '<option value="' + t.mint + '">' + escapeHtml(t.symbol) + ' (' + (t.timeWib || '').slice(11, 19) + ' · ' + escapeHtml(tag) + ')</option>';
          }).join('');
        if (cur) sel.value = cur;
        if (!document.getElementById('token-mint-input').value && data.tokens.length > 0) {
          const first = data.tokens.find(t => t.source === 'REAL_TRADE') || data.tokens[0];
          sel.value = first.mint;
          document.getElementById('token-mint-input').value = first.mint;
          analyzeSelectedToken(false);
        }
      } catch (e) {
        console.error('Load recent tokens failed:', e);
      }
    }

    async function analyzeSelectedToken(forceRefresh = false) {
      const mint = document.getElementById('token-mint-input').value.trim();
      if (!mint) return;
      const btn = document.getElementById('btn-analyze-token');
      const statusEl = document.getElementById('token-timeline-status');
      btn.disabled = true;
      btn.textContent = '⏳ Scanning RPC...';
      statusEl.innerHTML = '⏳ Mengambil histori on-chain Dev, Lead MM &amp; Bundlers untuk <span class="mono">' + escapeHtml(shortAddr(mint)) + '</span>...';
      try {
        const url = getApiUrl('/api/token-timeline?mint=' + encodeURIComponent(mint) + (forceRefresh ? '&refresh=1' : ''));
        const res = await fetch(url);
        const data = await res.json();
        if (!data.ok) throw new Error(data.error || 'Gagal analisa');
        latestTokenTimeline = data.timeline;
        renderTokenTimeline();
      } catch (e) {
        statusEl.innerHTML = '<span style="color:var(--rose);">❌ Gagal analisa token: ' + escapeHtml(e.message || e) + '</span>';
      } finally {
        btn.disabled = false;
        btn.textContent = '🔍 Analisa Token';
      }
    }

    function roleBadge(role) {
      if (role === 'BOT_REAL') return '<span class="badge" style="background:rgba(16,185,129,.25); color:#6ee7b7; border:1px solid rgba(16,185,129,.6);">🤖 BOT REAL</span>';
      if (role === 'BOT_PAPER') return '<span class="badge" style="background:rgba(99,102,241,.22); color:#a5b4fc; border:1px solid rgba(99,102,241,.5);">🧪 BOT PAPER</span>';
      if (role === 'DEV') return '<span class="badge" style="background:rgba(168,85,247,.18); color:#d8b4fe; border:1px solid rgba(168,85,247,.4);">👑 DEV</span>';
      if (role === 'LEAD') return '<span class="badge" style="background:rgba(6,182,212,.18); color:#67e8f9; border:1px solid rgba(6,182,212,.4);">🌟 LEAD MM</span>';
      if (role === 'BUNDLER') return '<span class="badge" style="background:rgba(245,158,11,.15); color:#fcd34d; border:1px solid rgba(245,158,11,.35);">📦 BUNDLER</span>';
      return '<span class="badge">' + role + '</span>';
    }

    function actionBadge(act) {
      if (act === 'BUY') return '<span style="color:var(--emerald); font-weight:700;">🟢 BUY</span>';
      if (act === 'SELL') return '<span style="color:var(--rose); font-weight:700;">🔴 SELL</span>';
      if (act === 'CREATE_TOKEN') return '<span style="color:#c084fc; font-weight:700;">🧬 CREATE</span>';
      if (act === 'INIT_LP') return '<span style="color:#60a5fa; font-weight:700;">💧 INIT LP</span>';
      if (act === 'LP_REMOVE') return '<span style="color:var(--rose); font-weight:800;">🚨 LP REMOVE</span>';
      return '<span style="color:var(--muted);">' + act + '</span>';
    }

    function renderTokenTimeline() {
      const t = latestTokenTimeline;
      if (!t) return;
      const s = t.summary || {};
      const statusEl = document.getElementById('token-timeline-status');
      statusEl.innerHTML = '✅ <strong>' + escapeHtml(t.symbol) + '</strong> (<span class="mono">' + shortAddr(t.mint) + '</span>) · Genesis: <span class="mono">' + t.t0Wib + '</span> · Durasi: <strong>' + t.durationSec + 's</strong> · Scan: ' + t.scanDurationMs + 'ms ' + (t.fromCache ? '(cache)' : '(live RPC)');

      const kpiEl = document.getElementById('token-kpi-strip');
      kpiEl.style.display = 'grid';
      kpiEl.innerHTML =
        '<div class="kpi-card" style="border-left:3px solid #a855f7;">' +
          '<div class="kpi-label">👑 Dev Creator</div>' +
          '<div class="kpi-val">' + (s.devCreateWib || '-') + '</div>' +
          '<div class="kpi-sub mono">' + (s.devAddr ? shortAddr(s.devAddr) : 'Unknown') + (s.devLpRemoveWib ? ' · 🚨 LP Pull ' + s.devLpRemoveWib + ' (+' + s.devLpRemoveOffsetSec + 's, +' + s.devExtractedSol + ' SOL)' : ' · Belum ada LP Pull di tx awal') + '</div>' +
        '</div>' +
        '<div class="kpi-card" style="border-left:3px solid #06b6d4;">' +
          '<div class="kpi-label">🌟 Lead MM Masuk</div>' +
          '<div class="kpi-val">' + (s.leadFirstWib || '-') + (s.leadFirstOffsetSec !== null ? ' <span style="font-size:0.85rem; color:var(--cyan);">(+' + s.leadFirstOffsetSec + 's)</span>' : '') + '</div>' +
          '<div class="kpi-sub mono">Buy: <strong>' + s.leadTotalBuySol + ' SOL</strong> · Sell: ' + s.leadTotalSellSol + ' SOL · ' + s.leadTxCount + ' tx</div>' +
        '</div>' +
        '<div class="kpi-card" style="border-left:3px solid #f59e0b;">' +
          '<div class="kpi-label">📦 Bundler Wave Masuk</div>' +
          '<div class="kpi-val">' + (s.bundlerFirstWib || '-') + (s.bundlerFirstOffsetSec !== null ? ' <span style="font-size:0.85rem; color:var(--amber);">(+' + s.bundlerFirstOffsetSec + 's)</span>' : '') + '</div>' +
          '<div class="kpi-sub mono"><strong>' + t.uniqueBundlersCount + ' unik bundler</strong> · First Wave: ' + s.bundlerFirstWaveBuySol + ' SOL · Total: ' + t.totalBundlerTxs + ' tx</div>' +
        '</div>' +
        '<div class="kpi-card" style="border-left:3px solid #10b981;">' +
          '<div class="kpi-label">' + (s.botRole === 'BOT_REAL' ? '🤖 Auto-Buy Bot (REAL)' : '🧪 Bot Entry (PAPER)') + '</div>' +
          '<div class="kpi-val">' + (s.botEntryWib ? s.botEntryWib + ' <span style="font-size:0.85rem; color:var(--emerald);">(+' + s.botEntryOffsetSec + 's)</span>' : 'Tidak Entry') + '</div>' +
          '<div class="kpi-sub mono">' + (s.botEntryWib ? 'Modal: $' + (s.botStakeUsd ?? '-') + ' · Exit: ' + (s.botExitWib || '-') + ' (+' + s.botExitOffsetSec + 's) · <strong>' + (s.botPnlPercent >= 0 ? '+' : '') + s.botPnlPercent + '%</strong>' : 'Total ' + t.totalMintTxs.toLocaleString() + ' tx on-chain') + '</div>' +
        '</div>';

      document.getElementById('token-filter-bar').style.display = 'flex';
      document.getElementById('token-timeline-wrap').style.display = 'block';
      renderTokenTimelineTable();
    }

    function renderTokenTimelineTable() {
      const t = latestTokenTimeline;
      if (!t) return;
      let evs = t.events || [];
      if (tokenTimelineFilter === 'BOT') evs = evs.filter(e => e.role === 'BOT_REAL' || e.role === 'BOT_PAPER');
      else if (tokenTimelineFilter === 'DEV_LEAD') evs = evs.filter(e => e.role === 'DEV' || e.role === 'LEAD' || e.role === 'GENESIS' || e.role === 'BOT_REAL' || e.role === 'BOT_PAPER');
      else if (tokenTimelineFilter === 'BUNDLER') evs = evs.filter(e => e.role === 'BUNDLER');
      else if (tokenTimelineFilter === 'BIG') evs = evs.filter(e => e.solAmount >= 1);

      document.getElementById('token-timeline-meta').textContent = 'Menampilkan ' + evs.length + ' event';
      document.getElementById('tbody-token-timeline').innerHTML = evs.length
        ? evs.map(e => {
            const isBot = e.role === 'BOT_REAL' || e.role === 'BOT_PAPER';
            const rowStyle = isBot ? 'background:rgba(16,185,129,0.10);' : '';
            const solColor = e.solDelta < 0 ? 'var(--emerald)' : e.solDelta > 0 ? 'var(--rose)' : 'var(--muted)';
            const solSign = e.solDelta > 0 ? '+' : '';
            const solDecimals = Math.abs(e.solDelta) > 0 && Math.abs(e.solDelta) < 0.05 ? 4 : 2;
            const tokStr = e.tokenDelta ? (e.tokenDelta > 0 ? '+' : '') + e.tokenDelta.toLocaleString() : '-';
            const txCell = e.sig ? '<a class="ext" href="https://solscan.io/tx/' + e.sig + '" target="_blank">Solscan ↗</a>' : '<span style="color:var(--muted); font-size:0.75rem;">' + (e.stakeUsd ? '$' + e.stakeUsd : '-') + '</span>';
            return '<tr style="' + rowStyle + '">' +
              '<td class="mono">' + e.timeOnlyWib + '</td>' +
              '<td class="mono" style="color:var(--cyan);">+' + e.offsetSec + 's</td>' +
              '<td>' + roleBadge(e.role) + '</td>' +
              '<td><span style="font-weight:600;">' + escapeHtml(e.label) + '</span> <span class="mono" style="color:var(--muted); font-size:0.75rem;">(' + shortAddr(e.wallet) + (isBot ? '' : ' · ' + e.walletTxCount + 'tx') + ')</span></td>' +
              '<td>' + actionBadge(e.action) + '</td>' +
              '<td class="mono" style="color:' + solColor + '; font-weight:700;">' + solSign + e.solDelta.toFixed(solDecimals) + ' SOL</td>' +
              '<td class="mono" style="font-size:0.78rem;">' + tokStr + '</td>' +
              '<td>' + txCell + '</td>' +
            '</tr>';
          }).join('')
        : '<tr><td colspan="8" style="color:var(--muted); text-align:center;">Tidak ada event pada filter ini.</td></tr>';
      enhanceDashboardTables();
    }

    fetchState();
    loadRecentTokens();
    setInterval(fetchState, 15000);
    setInterval(updateCountdown, 1000);
  </script>
</body>
</html>`;
}
