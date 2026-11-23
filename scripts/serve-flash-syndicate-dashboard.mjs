import { createServer } from 'node:http';
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';

const PORT = Number(process.env.FLASH_DASHBOARD_PORT ?? 4193);
const ROOT = process.cwd();
const DATA_DIR = join(ROOT, 'data', 'follower-flash');
const SETTINGS_FILE = join(DATA_DIR, 'flash-settings.json');
const TRADES_FILE = join(DATA_DIR, 'trades.jsonl');
const ACTIVE_POS_FILE = join(DATA_DIR, 'active-position.json');
const LOG_FILE = join(DATA_DIR, 'activity.log');
const WALLET_FILE = join(DATA_DIR, 'flash-wallet.json');

function safeReadJson(filePath, fallback) {
  try {
    if (existsSync(filePath)) {
      return JSON.parse(readFileSync(filePath, 'utf8'));
    }
  } catch {}
  return fallback;
}

function safeReadJsonl(filePath) {
  try {
    if (existsSync(filePath)) {
      const content = readFileSync(filePath, 'utf8');
      return content
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => {
          try {
            return JSON.parse(l);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    }
  } catch {}
  return [];
}

function safeReadLastLogs(filePath, limit = 50) {
  try {
    if (existsSync(filePath)) {
      const content = readFileSync(filePath, 'utf8');
      const lines = content.split('\n').filter((l) => l.trim().length > 0);
      return lines.slice(-limit);
    }
  } catch {}
  return [];
}

function getServiceStatus() {
  try {
    const out = execSync('systemctl --user is-active crypto-bot-flash-syndicate.service', {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
    }).trim();
    return out === 'active';
  } catch {
    return false;
  }
}

function getServicePid() {
  try {
    const out = execSync("systemctl --user show -p MainPID --value crypto-bot-flash-syndicate.service", {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
    }).trim();
    return out && out !== '0' ? out : null;
  } catch {
    return null;
  }
}

function computeStats(trades, solPriceUsd = 140.0) {
  const totalTrades = trades.length;
  if (totalTrades === 0) {
    return {
      totalTrades: 0,
      winTrades: 0,
      lossTrades: 0,
      winRate: 0,
      totalPnlSol: 0,
      totalPnlUsd: 0,
      avgDurationSec: 0,
      bestPnlPercent: 0,
    };
  }

  const winTrades = trades.filter((t) => (t.pnlPercent || 0) > 0);
  const lossTrades = trades.filter((t) => (t.pnlPercent || 0) <= 0);
  const totalPnlSol = trades.reduce((acc, t) => acc + (t.pnlSol || 0), 0);
  const totalPnlUsd = totalPnlSol * solPriceUsd;
  const totalDuration = trades.reduce((acc, t) => acc + (t.elapsedSeconds || 0), 0);
  const avgDurationSec = Math.round(totalDuration / totalTrades);
  const bestPnlPercent = Math.max(...trades.map((t) => t.pnlPercent || 0));

  return {
    totalTrades,
    winTrades: winTrades.length,
    lossTrades: lossTrades.length,
    winRate: Math.round((winTrades.length / totalTrades) * 100),
    totalPnlSol: Number(totalPnlSol.toFixed(4)),
    totalPnlUsd: Number(totalPnlUsd.toFixed(2)),
    avgDurationSec,
    bestPnlPercent: Number(bestPnlPercent.toFixed(1)),
  };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  // CORS Preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    });
    return res.end();
  }

  // API State
  if (url.pathname.endsWith('/api/state') || url.pathname === '/api/state') {
    const settings = safeReadJson(SETTINGS_FILE, {});
    const activePosition = safeReadJson(ACTIVE_POS_FILE, null);
    const wallet = safeReadJson(WALLET_FILE, {
      wallet: null,
      balanceSol: null,
      solUsd: 140.0,
      reclaimableRentSol: 0,
      emptyAccountsCount: 0,
      sessionReady: false,
    });
    const trades = safeReadJsonl(TRADES_FILE).reverse(); // latest first
    const recentLogs = safeReadLastLogs(LOG_FILE, 60);
    const isServiceActive = getServiceStatus();
    const pid = getServicePid();
    const stats = computeStats(trades, wallet.solUsd || 140.0);

    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(
      JSON.stringify({
        service: {
          active: isServiceActive,
          pid,
          name: 'crypto-bot-flash-syndicate.service',
          targetTab: 'Tab 2 (CDP 9223)',
        },
        wallet,
        settings,
        activePosition,
        trades,
        stats,
        recentLogs,
        timestamp: Date.now(),
      })
    );
    return;
  }

  // API Reclaim Rent
  if ((url.pathname.endsWith('/api/reclaim-rent') || url.pathname.endsWith('/api/autobuy/reclaim-rent')) && req.method === 'POST') {
    try {
      const { reclaimAllEmptyAccounts } = await import('./solana-rent-reclaimer.mjs');
      const result = await reclaimAllEmptyAccounts();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ ok: false, error: String(err) }));
    }
    return;
  }

  // API Update Settings / Config
  if ((url.pathname.endsWith('/api/settings') || url.pathname.endsWith('/api/autobuy/config') || url.pathname.endsWith('/api/autobuy/toggle')) && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      try {
        const patch = JSON.parse(body || '{}');
        const current = safeReadJson(SETTINGS_FILE, {});
        const updated = { ...current, ...patch };
        writeFileSync(SETTINGS_FILE, JSON.stringify(updated, null, 2), 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ ok: true, settings: updated }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ error: String(err) }));
      }
    });
    return;
  }

  // HTML Dashboard
  if (req.method === 'GET' || req.method === 'HEAD') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(renderFullGoldenStyleDashboardHtml());
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not Found');
});

function renderFullGoldenStyleDashboardHtml() {
  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>🏆 FLASH SYNDICATE (Zero-Rug Scalper) | cr.bbliong.io/add-syncidcate</title>
  <style>
    :root {
      --bg-dark: #090d16;
      --bg-panel: #0f172a;
      --card-bg: #141e33;
      --card-border: #1e293b;
      --primary: #818cf8;
      --emerald: #10b981;
      --rose: #f43f5e;
      --amber: #f59e0b;
      --cyan: #06b6d4;
      --purple: #a855f7;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: var(--bg-dark);
      color: #f1f5f9;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      padding: 24px 16px;
      line-height: 1.5;
    }
    .container { max-width: 1600px; margin: 0 auto; }
    .header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
      margin-bottom: 24px;
      padding-bottom: 16px;
      border-bottom: 1px solid var(--card-border);
    }
    .header-title h1 {
      font-size: 1.6rem;
      font-weight: 700;
      background: linear-gradient(135deg, #a5b4fc, #38bdf8, #f472b6, #fbbf24);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .header-subtitle { color: #94a3b8; font-size: 0.9rem; margin-top: 4px; }
    .nav-group { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    .nav-btn {
      display: inline-flex; align-items: center; gap: 6px;
      background: #1e293b; color: #cbd5e1; padding: 8px 14px;
      border-radius: 8px; text-decoration: none; font-size: 0.82rem;
      font-weight: 600; border: 1px solid #334155; transition: all 0.2s;
      cursor: pointer;
    }
    .nav-btn:hover { background: #334155; color: #fff; }
    .nav-btn.active { background: var(--primary); color: #fff; border-color: var(--primary); }

    .live-badge {
      display: inline-flex; align-items: center; gap: 6px;
      background: rgba(16, 185, 129, 0.15); color: var(--emerald);
      border: 1px solid rgba(16, 185, 129, 0.4);
      padding: 5px 12px; border-radius: 20px; font-size: 0.75rem; font-weight: 700;
    }
    .live-dot {
      width: 8px; height: 8px; border-radius: 50%; background: var(--emerald);
      box-shadow: 0 0 8px var(--emerald); animation: pulse 1.5s infinite;
    }
    @keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.4; } }

    /* Autobuy Bar & Scenario Selector */
    .autobuy-bar {
      display: flex;
      flex-direction: column;
      background: #141e33;
      border: 1px solid #334155;
      border-radius: 14px;
      padding: 18px 22px;
      margin-bottom: 24px;
      gap: 16px;
      box-shadow: 0 4px 20px rgba(0, 0, 0, 0.25);
    }
    .autobuy-top {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      padding-bottom: 12px;
    }
    .autobuy-title {
      font-weight: 700;
      font-size: 0.98rem;
      color: #f8fafc;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .autobuy-sub { font-size: 0.84rem; color: #cbd5e1; line-height: 1.45; }

    .status-pill {
      font-size: 0.72rem;
      padding: 3px 10px;
      border-radius: 6px;
      font-weight: 800;
      letter-spacing: 0.03em;
    }
    .status-off { background: rgba(148, 163, 184, 0.15); color: #94a3b8; border: 1px solid #475569; }
    .status-dryrun { background: rgba(56, 189, 248, 0.2); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.5); }
    .status-real { background: rgba(16, 185, 129, 0.2); color: #10b981; border: 1px solid rgba(16, 185, 129, 0.5); }

    .scenario-radio-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
      gap: 10px;
    }
    .scenario-radio-card {
      display: flex;
      align-items: center;
      gap: 12px;
      background: #0f172a;
      border: 1px solid #1e293b;
      border-radius: 10px;
      padding: 12px 14px;
      cursor: pointer;
      transition: all 0.2s;
      user-select: none;
    }
    .scenario-radio-card:hover { background: #1e293b; border-color: #475569; }
    .scenario-radio-card.active { border-color: var(--primary); background: rgba(129, 140, 248, 0.08); }
    .radio-circle {
      width: 18px; height: 18px; border-radius: 50%;
      border: 2px solid #64748b; display: flex; align-items: center; justify-content: center;
    }
    .scenario-radio-card.active .radio-circle {
      border-color: var(--primary); background: var(--primary);
    }
    .radio-circle-inner { width: 6px; height: 6px; border-radius: 50%; background: #fff; }

    /* Wallet Bar */
    .wallet-strip {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 14px;
      background: #0b1120;
      border: 1px solid #1e293b;
      border-radius: 10px;
      padding: 12px 16px;
    }
    .ws-item { display: flex; align-items: center; gap: 8px; }
    .ws-label { font-size: 0.72rem; color: #94a3b8; text-transform: uppercase; font-weight: 700; }
    .ws-val { font-size: 0.9rem; font-weight: 700; font-family: ui-monospace, monospace; }

    /* Inputs Grid */
    .config-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
      gap: 12px;
      background: #0b1120;
      border: 1px solid #1e293b;
      border-radius: 10px;
      padding: 14px 16px;
    }
    .cfg-field { display: flex; flex-direction: column; gap: 4px; }
    .cfg-label { font-size: 0.7rem; color: #94a3b8; font-weight: 700; text-transform: uppercase; }
    .cfg-input {
      background: #141e33;
      border: 1px solid #334155;
      color: #f8fafc;
      padding: 8px 10px;
      border-radius: 6px;
      font-size: 0.88rem;
      font-weight: 700;
      font-family: ui-monospace, monospace;
      outline: none;
    }
    .cfg-input:focus { border-color: var(--primary); }

    /* 3 Columns Scenario Grid */
    .scenarios-grid-3col {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 16px;
      margin-bottom: 24px;
    }
    @media (max-width: 1200px) {
      .scenarios-grid-3col { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    @media (max-width: 768px) {
      .scenarios-grid-3col { grid-template-columns: 1fr; }
    }

    .scenario-panel {
      background: var(--bg-panel);
      border: 1px solid var(--card-border);
      border-radius: 12px;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .panel-header { border-bottom: 1px solid #1e293b; padding-bottom: 8px; }
    .panel-title { font-size: 0.98rem; font-weight: 700; color: #f8fafc; display: flex; align-items: center; justify-content: space-between; }
    .panel-desc { font-size: 0.76rem; color: #94a3b8; margin-top: 4px; line-height: 1.4; }

    .stat-mini-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(95px, 1fr));
      gap: 6px;
    }
    .mini-stat {
      background: #0f172a;
      border: 1px solid #1e293b;
      border-radius: 8px;
      padding: 8px 10px;
    }
    .mini-label { font-size: 0.65rem; color: #94a3b8; text-transform: uppercase; }
    .mini-val { font-size: 1.05rem; font-weight: 700; margin-top: 2px; }
    .mini-sub { font-size: 0.64rem; color: #64748b; margin-top: 2px; }

    .val-emerald { color: var(--emerald); }
    .val-rose { color: var(--rose); }
    .val-amber { color: var(--amber); }
    .val-cyan { color: var(--cyan); }
    .val-primary { color: var(--primary); }
    .mono { font-family: ui-monospace, monospace; }

    .sub-section h5 { font-size: 0.78rem; color: #cbd5e1; margin-bottom: 6px; text-transform: uppercase; letter-spacing: 0.05em; }
    .empty-hint { font-size: 0.75rem; color: #64748b; font-style: italic; padding: 4px 0; }

    .pos-table { width: 100%; border-collapse: collapse; font-size: 0.74rem; }
    .pos-table th { background: #1e293b; color: #94a3b8; padding: 6px 8px; text-align: left; }
    .pos-table td { padding: 8px; border-bottom: 1px solid rgba(30, 41, 59, 0.5); word-break: break-word; }

    /* Stake Card Box */
    .stake-card-section {
      background: #0b1120;
      border: 1px solid #1e293b;
      border-radius: 8px;
      padding: 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .stake-section-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 0.74rem;
    }
    .stake-section-title { font-weight: 700; color: #cbd5e1; text-transform: uppercase; }
    .stake-current-val { font-weight: 700; color: var(--primary); font-family: ui-monospace, monospace; }

    .btn-stake-save {
      background: #1e293b;
      color: #f8fafc;
      border: 1px solid #475569;
      border-radius: 6px;
      padding: 8px 12px;
      font-size: 0.78rem;
      font-weight: 700;
      cursor: pointer;
      transition: all 0.2s;
    }
    .btn-stake-save:hover { background: #334155; border-color: #64748b; color: #fff; }

    /* History Table & Console */
    .history-card {
      background: var(--bg-panel);
      border: 1px solid var(--card-border);
      border-radius: 12px;
      padding: 18px;
      margin-bottom: 24px;
    }
    .history-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 14px;
    }
    .console-box {
      background: #06080d;
      border: 1px solid var(--card-border);
      border-radius: 8px;
      height: 240px;
      overflow-y: auto;
      padding: 12px;
      font-family: ui-monospace, monospace;
      font-size: 11px;
      line-height: 1.6;
    }
    .log-line { color: #cbd5e1; margin-bottom: 3px; word-break: break-all; }
    .log-line:hover { color: #fff; background: rgba(255, 255, 255, 0.03); }

    .tag-pill {
      font-size: 10px;
      padding: 2px 6px;
      border-radius: 4px;
      font-family: ui-monospace, monospace;
      font-weight: 700;
    }
    .reason-tp { background: rgba(16, 185, 129, 0.2); color: var(--emerald); }
    .reason-to { background: rgba(245, 158, 11, 0.2); color: var(--amber); }
    .reason-sl { background: rgba(244, 63, 94, 0.2); color: var(--rose); }
    .reason-rug { background: rgba(239, 68, 68, 0.25); color: #ef4444; }

    .countdown-bar-wrap {
      width: 100%;
      height: 6px;
      background: rgba(255, 255, 255, 0.08);
      border-radius: 3px;
      margin-top: 6px;
      overflow: hidden;
    }
    .countdown-bar-fill {
      height: 100%;
      background: linear-gradient(90deg, #10b981, #f59e0b, #f43f5e);
      width: 0%;
      transition: width 0.5s ease;
    }
  </style>
</head>
<body>
  <div class="container">
    <!-- Header -->
    <header class="header">
      <div class="header-title">
        <h1>⚡ FLASH SYNDICATE (Zero-Rug Scalper)</h1>
        <div class="header-subtitle">
          Sistem Otomatis Front-Run Sindikat Bundler & Eksekusi Swap Asli AMM (Meteora DYN2) Sebelum Dev Rugpull
        </div>
      </div>
      <div class="nav-group">
        <span class="live-badge" id="sol-price-pill" style="background: rgba(56, 189, 248, 0.15); color: #38bdf8; border-color: rgba(56, 189, 248, 0.4);">⚡ SOL: $-- USD</span>
        <span class="live-badge"><span class="live-dot"></span> LIVE TAB 2 (CDP 9223)</span>
        <button class="nav-btn active" onclick="setTimeWindow('all', this)">ALL</button>
        <button class="nav-btn" onclick="setTimeWindow('24h', this)">24H</button>
        <button class="nav-btn" onclick="setTimeWindow('8h', this)">8H</button>
        <button class="nav-btn" onclick="setTimeWindow('4h', this)">4H</button>
        <button class="nav-btn" onclick="setTimeWindow('1h', this)">1H</button>
        <a href="https://cr.bbliong.io/add-fol" target="_blank" class="nav-btn">Whale Hub (add-fol) ↗</a>
        <a href="https://gmgn.ai/sol/address/CM6dzYKMru3ewtoR737ZyesGfyFobc5tA9AJKYYrHCpG" target="_blank" class="nav-btn">GMGN Dev ↗</a>
      </div>
    </header>

    <!-- Autobuy & Wallet Bar -->
    <div class="autobuy-bar">
      <div class="autobuy-top">
        <div>
          <div class="autobuy-title">
            <span>⚡ PENGATURAN AUTO-BUY ON-CHAIN (REAL / DRY-RUN)</span>
            <span id="ab-status-pill" class="status-pill status-dryrun">STATUS: DRY_RUN</span>
          </div>
          <div class="autobuy-sub">
            Pilih mode eksekusi swap langsung ke Meteora DYN2 / Raydium melalui CDP Chrome 9223. Mode Dry-Run tetap mengambil kuotasi swap asli dan memverifikasi likuiditas AMM real-time.
          </div>
        </div>
      </div>

      <!-- Wallet & Rent Strip (SOL & USD $) -->
      <div class="wallet-strip">
        <div class="ws-item">
          <span class="ws-label">💳 Wallet Terdeteksi:</span>
          <span class="ws-val val-primary" id="wb-address">Mencari sesi...</span>
        </div>
        <div class="ws-item" style="border-left: 1px solid #1e293b; padding-left: 14px;">
          <span class="ws-label">Saldo SOL Live:</span>
          <span class="ws-val val-emerald" id="wb-balance">- SOL ($0.00 USD)</span>
        </div>
        <div class="ws-item" style="border-left: 1px solid #1e293b; padding-left: 14px;">
          <span class="ws-label">Rent Tersandera:</span>
          <span class="ws-val val-amber" id="wb-rent">0.0000 SOL ($0.00 USD)</span>
          <button id="btn-reclaim-rent" onclick="triggerReclaimRent()" class="btn-stake-save" style="padding: 2px 8px; font-size: 0.72rem; background: #eab308; color: #000; border: none;" title="Tutup token account kosong dan kembalikan SOL rent">
            ♻️ Reclaim
          </button>
        </div>
        <div class="ws-item" style="border-left: 1px solid #1e293b; padding-left: 14px;">
          <span class="ws-label">AMM Engine:</span>
          <span class="ws-val val-cyan" style="font-size: 0.8rem;">✅ GMGN /txproxy/v1 + WS</span>
        </div>
      </div>

      <!-- Scenario Radio Selector -->
      <div class="scenario-radio-grid">
        <div class="scenario-radio-card active" id="card-dryrun" onclick="setExecutionMode('DRY_RUN')">
          <div class="radio-circle"><div class="radio-circle-inner"></div></div>
          <div>
            <div style="font-size: 0.84rem; font-weight: 700; color: #f8fafc;">🧪 DRY-RUN (Simulasi Rute AMM Asli)</div>
            <div style="font-size: 0.72rem; color: #94a3b8;">Kuotasi AMM nyata, eksekusi simulasi, resiko $0</div>
          </div>
        </div>

        <div class="scenario-radio-card" id="card-real" onclick="setExecutionMode('REAL')">
          <div class="radio-circle"><div class="radio-circle-inner"></div></div>
          <div>
            <div style="font-size: 0.84rem; font-weight: 700; color: var(--emerald);">⚡ REAL AUTO-BUY (On-Chain)</div>
            <div style="font-size: 0.72rem; color: #94a3b8;">Kirim transaksi swap nyata via GMGN batch_order</div>
          </div>
        </div>

        <div class="scenario-radio-card" id="card-off" onclick="setExecutionMode('OFF')">
          <div class="radio-circle"><div class="radio-circle-inner"></div></div>
          <div>
            <div style="font-size: 0.84rem; font-weight: 700; color: #94a3b8;">⛔ MATIKAN (OFF)</div>
            <div style="font-size: 0.72rem; color: #64748b;">Hentikan pemindaian dan pembelian token baru</div>
          </div>
        </div>
      </div>

      <!-- Config Inputs (Full Parameters dengan Dollar USD & SOL) -->
      <div class="config-grid">
        <div class="cfg-field">
          <label class="cfg-label">Modal per Entry (SOL)</label>
          <input type="number" id="cfg-stake-sol" class="cfg-input" step="0.05" min="0.05" max="100" value="0.50" oninput="syncStakeFromSol(this.value)">
        </div>
        <div class="cfg-field">
          <label class="cfg-label">Modal per Entry (USD $)</label>
          <input type="number" id="cfg-stake-usd" class="cfg-input" step="1" min="1" max="10000" value="70.00" oninput="syncStakeFromUsd(this.value)">
        </div>
        <div class="cfg-field">
          <label class="cfg-label">Target Profit (%)</label>
          <input type="number" id="cfg-tp" class="cfg-input" step="1" min="5" max="500" value="35">
        </div>
        <div class="cfg-field">
          <label class="cfg-label">Trailing Stop (Trigger / Gap %)</label>
          <div style="display:flex; gap:6px;">
            <input type="number" id="cfg-trail-trigger" class="cfg-input" style="width:50%;" value="25" title="Trigger Trailing (%)">
            <input type="number" id="cfg-trail-dist" class="cfg-input" style="width:50%;" value="8" title="Distance / Drawdown (%)">
          </div>
        </div>
        <div class="cfg-field">
          <label class="cfg-label">Hard Timeout (Detik)</label>
          <input type="number" id="cfg-timeout" class="cfg-input" step="1" min="10" max="80" value="45">
        </div>
        <div class="cfg-field">
          <label class="cfg-label">Stop Loss (%)</label>
          <input type="number" id="cfg-sl" class="cfg-input" step="1" min="-50" max="-1" value="-15">
        </div>
        <div class="cfg-field">
          <label class="cfg-label">Slippage Buy / Sell (%)</label>
          <div style="display:flex; gap:6px;">
            <input type="number" id="cfg-slip-buy" class="cfg-input" style="width:50%;" value="15" title="Slippage Beli">
            <input type="number" id="cfg-slip-sell" class="cfg-input" style="width:50%;" value="20" title="Slippage Jual">
          </div>
        </div>
        <div class="cfg-field">
          <label class="cfg-label">Priority / Tip Fee (SOL)</label>
          <div style="display:flex; gap:6px;">
            <input type="number" id="cfg-prio-fee" class="cfg-input" style="width:50%;" step="0.0001" value="0.0001" title="Priority Fee">
            <input type="number" id="cfg-tip-fee" class="cfg-input" style="width:50%;" step="0.0001" value="0.0001" title="Jito Tip Fee">
          </div>
        </div>
        <div class="cfg-field" style="grid-column: span 2;">
          <label class="cfg-label">Target Dev Wallet Address</label>
          <input type="text" id="cfg-target-dev" class="cfg-input" value="CM6dzYKMru3ewtoR737ZyesGfyFobc5tA9AJKYYrHCpG">
        </div>
        <div class="cfg-field" style="justify-content: flex-end; align-items: flex-start;">
          <label style="display:flex; align-items:center; gap:8px; font-size:0.75rem; color:#cbd5e1; cursor:pointer; margin-bottom: 6px;">
            <input type="checkbox" id="cfg-auto-rent" checked style="width:16px; height:16px;">
            <span>Auto-Reclaim Rent SOL (0.002 SOL/akun)</span>
          </label>
          <button onclick="saveAllSettings()" class="btn-stake-save" style="background: var(--primary); color: #fff; border-color: var(--primary); height: 38px; width: 100%;">
            💾 Simpan Semua Pengaturan
          </button>
        </div>
      </div>
    </div>

    <!-- 🏆 3-COLUMNS SCENARIO CARDS GRID (Persis add-fol/golden) -->
    <div class="scenarios-grid-3col">
      <!-- Lane 1: Primary Flash Scalper -->
      <div class="scenario-panel" id="panel-lane1">
        <div class="panel-header">
          <div class="panel-title">
            <span>⚡ Lane 1: Flash Front-Run Scalper</span>
            <span class="status-pill status-real">PRIMARY</span>
          </div>
          <div class="panel-desc">
            Inflow 80–95 SOL terdeteksi dari Dev. Fast entry detik 5–10 dengan kuotasi swap asli. Take Profit +35%, hard timeout exit detik 45 sebelum Dev rug.
          </div>
        </div>

        <div class="stat-mini-grid">
          <div class="mini-stat">
            <div class="mini-label">Modal Lane</div>
            <div class="mini-val mono val-primary" id="l1-stake">0.50 SOL ($70.00)</div>
            <div class="mini-sub">Inflow: 85 SOL</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Win Rate</div>
            <div class="mini-val val-emerald" id="l1-winrate">90%</div>
            <div class="mini-sub" id="l1-trades-count">10 Trade</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Realized PnL</div>
            <div class="mini-val mono val-emerald" id="l1-pnl">+5.447 SOL</div>
            <div class="mini-sub" id="l1-pnl-usd">+$762.58 USD</div>
          </div>
        </div>

        <div class="stake-card-section">
          <div class="stake-section-header">
            <span class="stake-section-title">⚙️ Konfigurasi Target Lane 1</span>
            <span class="stake-current-val">TP: +35% · Exit: 45s</span>
          </div>
          <button onclick="document.getElementById('cfg-tp').value=35; document.getElementById('cfg-timeout').value=45; saveAllSettings();" class="btn-stake-save" style="width: 100%;">
            🎯 Set ke Parameter Optimal Lane 1
          </button>
        </div>

        <!-- Open Positions -->
        <div class="sub-section">
          <h5>🟡 Posisi Sedang Berjalan (<span id="l1-open-count">0</span>)</h5>
          <div id="l1-open-container">
            <div class="empty-hint">Tidak ada posisi terbuka (Kas bebas)</div>
          </div>
        </div>

        <!-- Recent Logs -->
        <div class="sub-section">
          <h5>📜 Aktivitas Terkini Lane 1</h5>
          <div id="l1-recent-logs" style="font-size: 0.74rem;">
            <div class="empty-hint">Menunggu event baru...</div>
          </div>
        </div>
      </div>

      <!-- Lane 2: Moonbag Trailing Runner -->
      <div class="scenario-panel" id="panel-lane2">
        <div class="panel-header">
          <div class="panel-title">
            <span>🚀 Lane 2: Moonbag Trailing Runner</span>
            <span class="status-pill status-dryrun">TRAILING</span>
          </div>
          <div class="panel-desc">
            Untuk koin dengan inflow bundler masif. Tahan posisi melampaui +35%, aktifkan trailing stop 8% dari puncak setelah gain &ge; +25%. Hard timeout detik 60.
          </div>
        </div>

        <div class="stat-mini-grid">
          <div class="mini-stat">
            <div class="mini-label">Trailing Gap</div>
            <div class="mini-val mono val-amber">8%</div>
            <div class="mini-sub">Trigger: +25%</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Target Max</div>
            <div class="mini-val val-cyan">+100%</div>
            <div class="mini-sub">Max Hold: 60s</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Best Wave</div>
            <div class="mini-val mono val-emerald" id="l2-best">+148.1%</div>
            <div class="mini-sub">Detik ke-30</div>
          </div>
        </div>

        <div class="stake-card-section">
          <div class="stake-section-header">
            <span class="stake-section-title">⚙️ Konfigurasi Trailing Lane 2</span>
            <span class="stake-current-val">Trigger: +25% · Gap: 8%</span>
          </div>
          <button onclick="document.getElementById('cfg-tp').value=100; document.getElementById('cfg-timeout').value=60; saveAllSettings();" class="btn-stake-save" style="width: 100%;">
            🚀 Aktifkan Profil Runner Lane 2
          </button>
        </div>

        <!-- Open Positions -->
        <div class="sub-section">
          <h5>🟡 Posisi Sedang Berjalan (<span id="l2-open-count">0</span>)</h5>
          <div id="l2-open-container">
            <div class="empty-hint">Tidak ada posisi terbuka</div>
          </div>
        </div>

        <!-- Recent Logs -->
        <div class="sub-section">
          <h5>📜 Aktivitas Terkini Lane 2</h5>
          <div id="l2-recent-logs" style="font-size: 0.74rem;">
            <div class="empty-hint">Menunggu sinyal runner...</div>
          </div>
        </div>
      </div>

      <!-- Lane 3: Anti-Rug Sentinel -->
      <div class="scenario-panel" id="panel-lane3">
        <div class="panel-header">
          <div class="panel-title">
            <span>🛡️ Lane 3: Anti-Rug Sentinel</span>
            <span class="status-pill status-off" style="color: #10b981; border-color: rgba(16, 185, 129, 0.4);">GUARD</span>
          </div>
          <div class="panel-desc">
            Sentinel kesehatan pool Meteora DYN2 per 1000ms. Jika router AMM merespons 'no route' atau Dev remove likuiditas lebih awal &rarr; Instant Emergency Cut ($0 fee).
          </div>
        </div>

        <div class="stat-mini-grid">
          <div class="mini-stat">
            <div class="mini-label">Monitoring</div>
            <div class="mini-val mono val-cyan">1000ms</div>
            <div class="mini-sub">CDP Tab 2</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Dev Remove</div>
            <div class="mini-val val-amber">100% Cut</div>
            <div class="mini-sub">Zero-Lag</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Rent Status</div>
            <div class="mini-val mono val-emerald" id="l3-rent-status">Auto-Reclaim</div>
            <div class="mini-sub">~0.002 SOL/akun</div>
          </div>
        </div>

        <div class="stake-card-section">
          <div class="stake-section-header">
            <span class="stake-section-title">⚙️ Konfigurasi Sentinel</span>
            <span class="stake-current-val">Guard: 100% Aktif</span>
          </div>
          <button onclick="triggerReclaimRent()" class="btn-stake-save" style="width: 100%; background: rgba(16, 185, 129, 0.2); border-color: #10b981; color: #10b981;">
            ♻️ Jalankan Audit Rent & Reclaim Sekarang
          </button>
        </div>

        <!-- Sentinel Status -->
        <div class="sub-section">
          <h5>🛡️ Status Pemindai On-Chain</h5>
          <div style="background: #0f172a; border: 1px solid #1e293b; border-radius: 8px; padding: 10px; font-size: 0.75rem; line-height: 1.6;">
            <div>Target Dev: <code class="val-primary" id="disp-target-dev">CM6dzYKM...HCpG</code></div>
            <div>Injeksi Valid: <span class="val-emerald">80.0 – 95.0 SOL</span></div>
            <div>Maks Delay Entry: <span class="val-amber">15 Detik</span></div>
            <div>Perlindungan Dev Remove: <span class="val-emerald">AKTIF</span></div>
          </div>
        </div>

        <!-- Recent Logs -->
        <div class="sub-section">
          <h5>📜 Log Sentinel Terakhir</h5>
          <div id="l3-recent-logs" style="font-size: 0.74rem;">
            <div class="empty-hint">Pemindai berjalan normal.</div>
          </div>
        </div>
      </div>
    </div>

    <!-- Riwayat Transaksi Selesai (Persis add-fol/golden dengan USD $) -->
    <div class="history-card">
      <div class="history-header">
        <div>
          <h2 style="font-size: 1.1rem; font-weight: 700; color: #f8fafc;">
            ✅ Riwayat Lengkap Eksekusi Flash Trade
          </h2>
          <div style="font-size: 0.8rem; color: #94a3b8; margin-top: 2px;">
            Menampilkan data kuotasi swap AMM asli, nilai Dollar ($) dan SOL, serta hasil transaksi real-time
          </div>
        </div>
        <span class="tag-pill reason-tp" id="history-counter">0 trade</span>
      </div>

      <div style="overflow-x: auto;">
        <table class="pos-table" style="font-size: 0.82rem;">
          <thead>
            <tr>
              <th>Token</th>
              <th>Waktu (WIB)</th>
              <th>Durasi</th>
              <th>Entry &rarr; Exit Price ($)</th>
              <th>Modal (SOL / USD)</th>
              <th>PnL %</th>
              <th>PnL (SOL & USD $)</th>
              <th>Alasan Exit</th>
            </tr>
          </thead>
          <tbody id="history-tbody">
            <tr>
              <td colspan="8" style="text-align: center; color: #64748b; padding: 30px;">
                Memuat riwayat transaksi...
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <!-- Live Console -->
    <div class="history-card">
      <div class="history-header">
        <h2 style="font-size: 1.1rem; font-weight: 700; color: #f8fafc;">
          📜 Live Worker Console Stream
        </h2>
        <span class="live-badge" style="font-size: 0.7rem;">Auto-scroll</span>
      </div>
      <div class="console-box" id="console-stream">
        <div style="color: #64748b;">Menghubungkan ke worker stream...</div>
      </div>
    </div>
  </div>

  <script>
    let activeTimeWindow = 'all';
    window._lastData = null;
    let liveSolUsd = 140.0;

    function getApiUrl(endpoint) {
      let p = window.location.pathname;
      while (p.endsWith('/')) {
        p = p.slice(0, -1);
      }
      return (p || '') + endpoint;
    }

    function setTimeWindow(tw, btn) {
      activeTimeWindow = tw;
      document.querySelectorAll('.nav-group .nav-btn').forEach(b => b.classList.remove('active'));
      if (btn) btn.classList.add('active');
      if (window._lastData) renderDashboardData(window._lastData);
    }

    function syncStakeFromSol(val) {
      const sol = parseFloat(val);
      if (!isNaN(sol) && sol > 0 && liveSolUsd > 0) {
        document.getElementById('cfg-stake-usd').value = (sol * liveSolUsd).toFixed(2);
      }
    }

    function syncStakeFromUsd(val) {
      const usd = parseFloat(val);
      if (!isNaN(usd) && usd > 0 && liveSolUsd > 0) {
        document.getElementById('cfg-stake-sol').value = (usd / liveSolUsd).toFixed(3);
      }
    }

    async function setExecutionMode(mode) {
      const isDry = mode === 'DRY_RUN';
      const isEnabled = mode !== 'OFF';
      
      if (mode === 'REAL') {
        if (!confirm('⚠️ PERINGATAN: Mengaktifkan REAL AUTO-BUY?\\nBot akan menembak transaksi swap asli on-chain menggunakan saldo SOL wallet!')) return;
      }

      try {
        const res = await fetch(getApiUrl('/api/settings'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dryRun: isDry, enabled: isEnabled })
        });
        const data = await res.json();
        if (data.ok) {
          updateDashboard();
        }
      } catch (err) {
        alert('Gagal update mode: ' + err.message);
      }
    }

    async function saveAllSettings() {
      const stakeSol = parseFloat(document.getElementById('cfg-stake-sol').value);
      const stakeUsd = parseFloat(document.getElementById('cfg-stake-usd').value);
      const tp = parseFloat(document.getElementById('cfg-tp').value);
      const timeout = parseInt(document.getElementById('cfg-timeout').value, 10);
      const trailTrigger = parseFloat(document.getElementById('cfg-trail-trigger').value);
      const trailDist = parseFloat(document.getElementById('cfg-trail-dist').value);
      const sl = parseFloat(document.getElementById('cfg-sl').value);
      const slipBuy = parseFloat(document.getElementById('cfg-slip-buy').value);
      const slipSell = parseFloat(document.getElementById('cfg-slip-sell').value);
      const prioFee = parseFloat(document.getElementById('cfg-prio-fee').value);
      const tipFee = parseFloat(document.getElementById('cfg-tip-fee').value);
      const targetDev = document.getElementById('cfg-target-dev').value.trim();
      const autoRent = document.getElementById('cfg-auto-rent').checked;

      if (!stakeSol || stakeSol <= 0) return alert('Modal stake tidak valid');
      if (!tp || tp <= 0) return alert('Target Profit tidak valid');
      if (!timeout || timeout < 10) return alert('Timeout minimal 10 detik');

      try {
        const res = await fetch(getApiUrl('/api/settings'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            stakeSol,
            stakeUsd,
            takeProfitPercent: tp,
            hardTimeoutSeconds: timeout,
            trailingStopTriggerPercent: trailTrigger || 25,
            trailingStopDistancePercent: trailDist || 8,
            emergencyStopLossPercent: sl || -15,
            buySlippagePercent: slipBuy || 15,
            sellSlippagePercent: slipSell || 20,
            priorityFeeSol: prioFee || 0.0001,
            tipFeeSol: tipFee || 0.0001,
            targetDevWallet: targetDev,
            autoReclaimRent: autoRent,
          })
        });
        const data = await res.json();
        if (data.ok) {
          alert('✅ Pengaturan Auto-Buy berhasil disimpan!');
          updateDashboard();
        }
      } catch (err) {
        alert('Gagal menyimpan pengaturan: ' + err.message);
      }
    }

    async function triggerReclaimRent() {
      const btn = document.getElementById('btn-reclaim-rent');
      btn.innerText = '⏳ Reclaiming...';
      btn.disabled = true;
      try {
        const res = await fetch(getApiUrl('/api/reclaim-rent'), { method: 'POST' });
        const result = await res.json();
        if (result.ok) {
          alert('✅ Reclaim Berhasil! ' + (result.message || (result.reclaimedCount + ' akun ditutup, +' + (result.reclaimedSol || 0).toFixed(4) + ' SOL dikembalikan.')));
        } else {
          alert('⚠️ Reclaim: ' + (result.message || result.error || 'Tidak ada akun kosong'));
        }
      } catch (e) {
        alert('Gagal menghubungi server reclaim: ' + e.message);
      } finally {
        btn.innerText = '♻️ Reclaim';
        btn.disabled = false;
        updateDashboard();
      }
    }

    async function updateDashboard() {
      try {
        const res = await fetch(getApiUrl('/api/state'));
        const data = await res.json();
        window._lastData = data;
        renderDashboardData(data);
      } catch (err) {
        console.error('Update error:', err);
      }
    }

    function renderDashboardData(data) {
      const s = data.settings || {};
      const w = data.wallet || {};
      liveSolUsd = w.solUsd || 140.0;

      // 0. Live SOL Price Pill
      const solPill = document.getElementById('sol-price-pill');
      if (solPill) {
        solPill.innerText = '⚡ 1 SOL = $' + liveSolUsd.toFixed(2) + ' USD';
      }

      // 1. Autobuy Status Pill & Radio Cards
      const pill = document.getElementById('ab-status-pill');
      const cDry = document.getElementById('card-dryrun');
      const cReal = document.getElementById('card-real');
      const cOff = document.getElementById('card-off');

      cDry.classList.remove('active');
      cReal.classList.remove('active');
      cOff.classList.remove('active');

      if (!s.enabled) {
        pill.className = 'status-pill status-off';
        pill.innerText = 'STATUS: OFF (NON-AKTIF)';
        cOff.classList.add('active');
      } else if (s.dryRun) {
        pill.className = 'status-pill status-dryrun';
        pill.innerText = 'STATUS: DRY_RUN (🧪 PAPER AMM QUOTE)';
        cDry.classList.add('active');
      } else {
        pill.className = 'status-pill status-real';
        pill.innerText = 'STATUS: REAL (⚡ LIVE ON-CHAIN)';
        cReal.classList.add('active');
      }

      // 1.1 Inisialisasi Nilai Input Form Pengaturan dari flash-settings.json
      if (!window._formInitialized && s) {
        if (s.stakeSol) {
          document.getElementById('cfg-stake-sol').value = s.stakeSol;
          document.getElementById('cfg-stake-usd').value = (s.stakeSol * liveSolUsd).toFixed(2);
        }
        if (s.takeProfitPercent) document.getElementById('cfg-tp').value = s.takeProfitPercent;
        if (s.hardTimeoutSeconds) document.getElementById('cfg-timeout').value = s.hardTimeoutSeconds;
        if (s.trailingStopTriggerPercent) document.getElementById('cfg-trail-trigger').value = s.trailingStopTriggerPercent;
        if (s.trailingStopDistancePercent) document.getElementById('cfg-trail-dist').value = s.trailingStopDistancePercent;
        if (s.emergencyStopLossPercent) document.getElementById('cfg-sl').value = s.emergencyStopLossPercent;
        if (s.buySlippagePercent) document.getElementById('cfg-slip-buy').value = s.buySlippagePercent;
        if (s.sellSlippagePercent) document.getElementById('cfg-slip-sell').value = s.sellSlippagePercent;
        if (s.priorityFeeSol) document.getElementById('cfg-prio-fee').value = s.priorityFeeSol;
        if (s.tipFeeSol) document.getElementById('cfg-tip-fee').value = s.tipFeeSol;
        if (s.targetDevWallet) document.getElementById('cfg-target-dev').value = s.targetDevWallet;
        if (s.autoReclaimRent !== undefined) document.getElementById('cfg-auto-rent').checked = s.autoReclaimRent;
        window._formInitialized = true;
      }

      // 2. Wallet Strip with USD
      if (w.wallet) {
        document.getElementById('wb-address').innerText = w.wallet.slice(0, 4) + '...' + w.wallet.slice(-4);
        document.getElementById('wb-address').title = w.wallet;
      } else {
        document.getElementById('wb-address').innerText = 'Mencari sesi...';
      }

      if (w.balanceSol !== null && w.balanceSol !== undefined) {
        const balUsd = (w.balanceSol * liveSolUsd).toFixed(2);
        document.getElementById('wb-balance').innerText = w.balanceSol.toFixed(4) + ' SOL ($' + balUsd + ' USD)';
      } else {
        document.getElementById('wb-balance').innerText = '- SOL ($0.00 USD)';
      }

      const rentSol = w.reclaimableRentSol || 0;
      const rentUsd = (rentSol * liveSolUsd).toFixed(2);
      document.getElementById('wb-rent').innerText = rentSol.toFixed(4) + ' SOL ($' + rentUsd + ' USD)';

      // 3. Lane 1 Stats with USD
      const stats = data.stats || {};
      const stakeSolVal = s.stakeSol || 0.5;
      const stakeUsdVal = (stakeSolVal * liveSolUsd).toFixed(2);
      document.getElementById('l1-stake').innerText = stakeSolVal + ' SOL ($' + stakeUsdVal + ')';
      document.getElementById('l1-winrate').innerText = stats.winRate + '%';
      document.getElementById('l1-trades-count').innerText = stats.totalTrades + ' Trade (' + stats.winTrades + 'W/' + stats.lossTrades + 'L)';
      
      const pnlSign = stats.totalPnlSol >= 0 ? '+' : '';
      document.getElementById('l1-pnl').innerText = pnlSign + stats.totalPnlSol + ' SOL';
      document.getElementById('l1-pnl').className = 'mini-val mono ' + (stats.totalPnlSol >= 0 ? 'val-emerald' : 'val-rose');
      document.getElementById('l1-pnl-usd').innerText = pnlSign + '$' + stats.totalPnlUsd + ' USD';

      document.getElementById('l2-best').innerText = '+' + stats.bestPnlPercent + '%';

      if (document.getElementById('disp-target-dev')) {
        const dev = s.targetDevWallet || 'CM6dzYKMru3ewtoR737ZyesGfyFobc5tA9AJKYYrHCpG';
        document.getElementById('disp-target-dev').innerText = dev.slice(0, 8) + '...' + dev.slice(-4);
      }

      // 4. Active Position Rendering with USD
      const pos = data.activePosition;
      const l1OpenCont = document.getElementById('l1-open-container');
      const l1Count = document.getElementById('l1-open-count');

      if (pos) {
        l1Count.innerText = '1';
        const curPnl = pos.peakPnlPercent || 0;
        const sign = curPnl >= 0 ? '+' : '';
        const elapsedSec = Math.floor((Date.now() - pos.entryTime) / 1000);
        const pct = Math.min(100, Math.round((elapsedSec / (s.hardTimeoutSeconds || 45)) * 100));
        const posStakeSol = pos.stakeSol || stakeSolVal;
        const posStakeUsd = (posStakeSol * liveSolUsd).toFixed(2);
        const pnlSolEst = (posStakeSol * (curPnl / 100)).toFixed(4);
        const pnlUsdEst = (Number(pnlSolEst) * liveSolUsd).toFixed(2);

        l1OpenCont.innerHTML = '<table class="pos-table">' +
          '<thead><tr><th>Token</th><th>Entry</th><th>Price Live</th><th>Modal</th><th>PnL Live</th></tr></thead>' +
          '<tbody><tr>' +
            '<td><strong>' + pos.symbol + '</strong><br><span style="font-size:10px; color:#94a3b8;">' + (pos.mint ? pos.mint.slice(0, 6) + '...' : '') + '</span></td>' +
            '<td class="mono">$' + (pos.entryPriceUsd||0).toFixed(6) + '</td>' +
            '<td class="mono">$' + (pos.peakPriceUsd||0).toFixed(6) + '</td>' +
            '<td class="mono">' + posStakeSol + ' SOL ($' + posStakeUsd + ')</td>' +
            '<td class="mono ' + (curPnl >= 0 ? 'val-emerald' : 'val-rose') + '" style="font-weight:700;">' + sign + curPnl.toFixed(1) + '%<br><span style="font-size:10px;">(' + sign + pnlSolEst + ' SOL / ' + sign + '$' + pnlUsdEst + ')</span></td>' +
          '</tr></tbody>' +
        '</table>' +
        '<div style="margin-top:6px; font-size:11px; display:flex; justify-content:space-between;">' +
          '<span>⏱️ Timer: ' + elapsedSec + 's / ' + (s.hardTimeoutSeconds || 45) + 's</span>' +
          '<span style="color:var(--amber);">Exit Detik ' + (s.hardTimeoutSeconds || 45) + '</span>' +
        '</div>' +
        '<div class="countdown-bar-wrap"><div class="countdown-bar-fill" style="width:' + pct + '%;"></div></div>';
      } else {
        l1Count.innerText = '0';
        l1OpenCont.innerHTML = '<div class="empty-hint">Tidak ada posisi terbuka (Kas bebas)</div>';
      }

      // 5. Recent Logs
      const logs = data.recentLogs || [];
      const l1Logs = document.getElementById('l1-recent-logs');
      if (logs.length > 0) {
        const last3 = logs.slice(-3);
        l1Logs.innerHTML = last3.map(l => '<div style="color:#cbd5e1; padding:2px 0;">' + escapeHtml(l) + '</div>').join('');
      }

      // 6. History Table with Window Filter and USD
      const allTrades = data.trades || [];
      const cutoffMap = {
        '1h': 1 * 3600 * 1000,
        '4h': 4 * 3600 * 1000,
        '8h': 8 * 3600 * 1000,
        '24h': 24 * 3600 * 1000,
        'all': Infinity,
      };
      const cutoff = cutoffMap[activeTimeWindow] || Infinity;
      const now = Date.now();
      const filteredTrades = cutoff === Infinity 
        ? allTrades 
        : allTrades.filter(t => (now - t.entryTime) <= cutoff);

      document.getElementById('history-counter').innerText = filteredTrades.length + ' trade';

      const tbody = document.getElementById('history-tbody');
      if (filteredTrades.length > 0) {
        tbody.innerHTML = filteredTrades.map(t => {
          const sign = (t.pnlPercent || 0) >= 0 ? '+' : '';
          const pColor = (t.pnlPercent || 0) >= 0 ? '#10b981' : '#f43f5e';
          const tWib = new Date(t.entryTime).toLocaleTimeString('id-ID');
          const tStakeSol = t.stakeSol || 0.5;
          const tStakeUsd = t.stakeUsd ? t.stakeUsd.toFixed(2) : (tStakeSol * liveSolUsd).toFixed(2);
          const tPnlSol = t.pnlSol || 0;
          const tPnlUsd = t.pnlUsd !== undefined ? t.pnlUsd.toFixed(2) : (tPnlSol * liveSolUsd).toFixed(2);
          
          let rClass = 'tag-pill';
          if (t.exitReason === 'TAKE_PROFIT') rClass += ' reason-tp';
          else if (t.exitReason === 'HARD_TIMEOUT_45S') rClass += ' reason-to';
          else if (t.exitReason === 'STOP_LOSS') rClass += ' reason-sl';
          else if (t.exitReason === 'DEV_EARLY_REMOVE' || t.exitReason === 'ZERO_LAG_DEV_DUMP') rClass += ' reason-rug';

          return '<tr>' +
            '<td><strong>' + t.symbol + '</strong><br><span class="mono" style="font-size:10px; color:#94a3b8;">' + (t.mint ? t.mint.slice(0, 6) + '...' : '') + '</span></td>' +
            '<td class="mono">' + tWib + '</td>' +
            '<td class="mono">' + (t.elapsedSeconds || 0) + 's</td>' +
            '<td class="mono" style="font-size:11px;">$' + (t.entryPriceUsd||0).toFixed(6) + ' &rarr; $' + (t.exitPriceUsd||0).toFixed(6) + '</td>' +
            '<td class="mono">' + tStakeSol + ' SOL ($' + tStakeUsd + ')</td>' +
            '<td class="mono" style="color:' + pColor + '; font-weight:700;">' + sign + (t.pnlPercent||0).toFixed(1) + '%</td>' +
            '<td class="mono" style="color:' + pColor + '; font-weight:700;">' + sign + tPnlSol.toFixed(4) + ' SOL (' + sign + '$' + tPnlUsd + ')</td>' +
            '<td><span class="' + rClass + '">' + (t.exitReason || '-') + '</span></td>' +
          '</tr>';
        }).join('');
      } else {
        tbody.innerHTML = '<tr><td colspan="8" style="text-align: center; color: #64748b; padding: 30px;">Tidak ada riwayat transaksi pada jendela waktu ini.</td></tr>';
      }

      // 7. Console Stream
      const cBox = document.getElementById('console-stream');
      if (logs.length > 0) {
        cBox.innerHTML = logs.map(l => '<div class="log-line">' + escapeHtml(l) + '</div>').join('');
        cBox.scrollTop = cBox.scrollHeight;
      }
    }

    function escapeHtml(str) {
      return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    setInterval(updateDashboard, 1500);
    updateDashboard();
  </script>
</body>
</html>`;
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`⚡ Flash Syndicate Dashboard server live at http://127.0.0.1:${PORT}`);
});
