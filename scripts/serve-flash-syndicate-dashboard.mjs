import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';

const PORT = Number(process.env.FLASH_DASHBOARD_PORT ?? 4193);
const ROOT = process.cwd();
const DATA_DIR = join(ROOT, 'data', 'follower-flash');
const SETTINGS_FILE = join(DATA_DIR, 'flash-settings.json');
const TRADES_FILE = join(DATA_DIR, 'trades.jsonl');
const ACTIVE_POS_FILE = join(DATA_DIR, 'active-position.json');
const LOG_FILE = join(DATA_DIR, 'activity.log');

function safeReadJson(filePath, fallback = null) {
  if (existsSync(filePath)) {
    try {
      return JSON.parse(readFileSync(filePath, 'utf8'));
    } catch {}
  }
  return fallback;
}

function safeReadJsonl(filePath) {
  if (!existsSync(filePath)) return [];
  try {
    return readFileSync(filePath, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function safeReadLastLogs(filePath, maxLines = 50) {
  if (!existsSync(filePath)) return [];
  try {
    const lines = readFileSync(filePath, 'utf8').split(/\r?\n/).filter(Boolean);
    return lines.slice(-maxLines);
  } catch {
    return [];
  }
}

function getServiceStatus() {
  try {
    const out = execSync('systemctl --user is-active crypto-bot-flash-syndicate.service 2>/dev/null', { encoding: 'utf8' }).trim();
    return out === 'active';
  } catch {
    return false;
  }
}

function getServicePid() {
  try {
    const out = execSync('systemctl --user show -p MainPID --value crypto-bot-flash-syndicate.service 2>/dev/null', { encoding: 'utf8' }).trim();
    return out && out !== '0' ? out : null;
  } catch {
    return null;
  }
}

function computeStats(trades) {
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
  const estSolPrice = 72.0;
  const totalPnlUsd = totalPnlSol * estSolPrice;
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

  // API State
  if (url.pathname.endsWith('/api/state') || url.pathname === '/api/state') {
    const settings = safeReadJson(SETTINGS_FILE, {});
    const activePosition = safeReadJson(ACTIVE_POS_FILE, null);
    const trades = safeReadJsonl(TRADES_FILE).reverse(); // latest first
    const recentLogs = safeReadLastLogs(LOG_FILE, 60);
    const isServiceActive = getServiceStatus();
    const pid = getServicePid();
    const stats = computeStats(trades);

    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(
      JSON.stringify({
        service: {
          active: isServiceActive,
          pid,
          name: 'crypto-bot-flash-syndicate.service',
          targetTab: 'Tab 2 (CDP 9223)',
        },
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

  // API Update Settings
  if ((url.pathname.endsWith('/api/settings') || url.pathname === '/api/settings') && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      try {
        const newSettings = JSON.parse(body);
        const current = safeReadJson(SETTINGS_FILE, {});
        const updated = { ...current, ...newSettings };
        writeFileSync(SETTINGS_FILE, JSON.stringify(updated, null, 2), 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, settings: updated }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: String(err) }));
      }
    });
    return;
  }

  // HTML Dashboard (serve on /, /x, /add-syndicate, /add-syncidcate, or any matching path)
  if (req.method === 'GET' || req.method === 'HEAD') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (req.method === 'HEAD') {
      res.end();
    } else {
      res.end(renderDashboardHtml());
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not Found');
});

function renderDashboardHtml() {
  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>⚡ Flash Syndicate Scalper — Live Dashboard</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;600;700;800&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet">
  <style>
    :root {
      --bg-dark: #0a0d14;
      --card-bg: #111622;
      --card-border: rgba(255, 255, 255, 0.08);
      --accent-purple: #818cf8;
      --accent-cyan: #38bdf8;
      --accent-green: #34d399;
      --accent-red: #f87171;
      --accent-amber: #fbbf24;
      --text-main: #f8fafc;
      --text-muted: #94a3b8;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background-color: var(--bg-dark);
      color: var(--text-main);
      font-family: 'Plus Jakarta Sans', sans-serif;
      padding: 24px;
      line-height: 1.5;
    }
    .mono { font-family: 'JetBrains Mono', monospace; }
    .container { max-width: 1300px; margin: 0 auto; }
    
    /* Header */
    header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding-bottom: 20px;
      border-bottom: 1px solid var(--card-border);
      margin-bottom: 24px;
      flex-wrap: wrap;
      gap: 16px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .logo-icon {
      width: 42px;
      height: 42px;
      background: linear-gradient(135deg, #6366f1 0%, #a855f7 100%);
      border-radius: 10px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 22px;
      box-shadow: 0 0 20px rgba(99, 102, 241, 0.4);
    }
    .brand h1 { font-size: 20px; font-weight: 800; letter-spacing: -0.5px; }
    .brand p { font-size: 13px; color: var(--text-muted); }
    .header-badges { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    .badge {
      padding: 6px 12px;
      border-radius: 9999px;
      font-size: 12px;
      font-weight: 700;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      border: 1px solid transparent;
    }
    .badge-live { background: rgba(52, 211, 153, 0.12); color: var(--accent-green); border-color: rgba(52, 211, 153, 0.3); }
    .badge-tab { background: rgba(56, 189, 248, 0.12); color: var(--accent-cyan); border-color: rgba(56, 189, 248, 0.3); }
    .badge-mode { background: rgba(129, 140, 248, 0.12); color: var(--accent-purple); border-color: rgba(129, 140, 248, 0.3); }
    .btn-link {
      padding: 6px 14px;
      border-radius: 8px;
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid var(--card-border);
      color: var(--text-main);
      text-decoration: none;
      font-size: 12px;
      font-weight: 600;
      transition: all 0.2s;
    }
    .btn-link:hover { background: rgba(255, 255, 255, 0.12); }

    /* Top Stats Grid */
    .stats-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 16px;
      margin-bottom: 24px;
    }
    .card {
      background: var(--card-bg);
      border: 1px solid var(--card-border);
      border-radius: 14px;
      padding: 18px;
      position: relative;
      overflow: hidden;
    }
    .stat-label { font-size: 12px; font-weight: 600; color: var(--text-muted); margin-bottom: 6px; text-transform: uppercase; letter-spacing: 0.5px; }
    .stat-val { font-size: 24px; font-weight: 800; }
    .stat-sub { font-size: 12px; color: var(--text-muted); margin-top: 4px; }
    .val-green { color: var(--accent-green); }
    .val-purple { color: var(--accent-purple); }
    .val-cyan { color: var(--accent-cyan); }
    .val-amber { color: var(--accent-amber); }

    /* Active Position Banner / Radar */
    .active-card {
      background: linear-gradient(135deg, rgba(30, 27, 75, 0.6) 0%, rgba(17, 22, 34, 0.9) 100%);
      border: 1px solid rgba(129, 140, 248, 0.3);
      border-radius: 16px;
      padding: 24px;
      margin-bottom: 24px;
      position: relative;
    }
    .radar-idle {
      display: flex;
      align-items: center;
      gap: 18px;
      padding: 10px 0;
    }
    .pulse-ring {
      width: 48px;
      height: 48px;
      border-radius: 50%;
      background: rgba(129, 140, 248, 0.15);
      border: 2px solid var(--accent-purple);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 20px;
      animation: pulse 2s infinite ease-in-out;
    }
    @keyframes pulse {
      0% { transform: scale(0.95); box-shadow: 0 0 0 0 rgba(129, 140, 248, 0.5); }
      70% { transform: scale(1.05); box-shadow: 0 0 0 16px rgba(129, 140, 248, 0); }
      100% { transform: scale(0.95); box-shadow: 0 0 0 0 rgba(129, 140, 248, 0); }
    }
    .radar-title { font-size: 17px; font-weight: 700; color: #e0e7ff; margin-bottom: 4px; }
    .radar-desc { font-size: 13px; color: var(--text-muted); }

    /* Position Active Grid */
    .pos-grid {
      display: grid;
      grid-template-columns: 1fr 1fr 1fr;
      gap: 16px;
      margin-top: 16px;
    }
    .pos-box {
      background: rgba(0, 0, 0, 0.25);
      padding: 14px;
      border-radius: 10px;
      border: 1px solid rgba(255, 255, 255, 0.05);
    }
    .countdown-bar-wrap {
      margin-top: 18px;
      background: rgba(0, 0, 0, 0.4);
      border-radius: 9999px;
      height: 12px;
      position: relative;
      overflow: hidden;
      border: 1px solid var(--card-border);
    }
    .countdown-bar-fill {
      height: 100%;
      width: 0%;
      background: linear-gradient(90deg, #34d399 0%, #fbbf24 60%, #f87171 100%);
      transition: width 0.5s ease;
    }

    /* Layout Two Columns */
    .main-layout {
      display: grid;
      grid-template-columns: 2fr 1fr;
      gap: 24px;
    }
    @media (max-width: 1024px) {
      .main-layout { grid-template-columns: 1fr; }
    }

    /* Table Styles */
    .table-wrap {
      overflow-x: auto;
      margin-top: 14px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
      text-align: left;
    }
    th {
      color: var(--text-muted);
      font-weight: 600;
      padding: 10px 14px;
      border-bottom: 1px solid var(--card-border);
      text-transform: uppercase;
      font-size: 11px;
      letter-spacing: 0.5px;
    }
    td {
      padding: 12px 14px;
      border-bottom: 1px solid rgba(255, 255, 255, 0.04);
    }
    tr:hover td { background: rgba(255, 255, 255, 0.02); }

    /* Terminal Console */
    .console-box {
      background: #06080e;
      border: 1px solid var(--card-border);
      border-radius: 12px;
      padding: 14px;
      font-family: 'JetBrains Mono', monospace;
      font-size: 12px;
      height: 480px;
      overflow-y: auto;
      color: #cbd5e1;
      line-height: 1.6;
    }
    .log-line { margin-bottom: 4px; word-break: break-all; }
    .log-line:hover { color: #fff; background: rgba(255, 255, 255, 0.03); }

    .tag-pill {
      font-size: 10px;
      padding: 2px 6px;
      border-radius: 4px;
      background: rgba(255, 255, 255, 0.08);
      font-family: 'JetBrains Mono', monospace;
    }
    .reason-tp { background: rgba(52, 211, 153, 0.2); color: var(--accent-green); font-weight: 700; }
    .reason-to { background: rgba(251, 191, 36, 0.2); color: var(--accent-amber); font-weight: 700; }
    .reason-sl { background: rgba(248, 113, 113, 0.2); color: var(--accent-red); font-weight: 700; }
  </style>
</head>
<body>
  <div class="container">
    <!-- Header -->
    <header>
      <div class="brand">
        <div class="logo-icon">⚡</div>
        <div>
          <h1>Flash Syndicate Front-Run Scalper</h1>
          <p>Pemantau Real-Time Penyerbuan Bundler & Eksekusi Kilat Sebelum Dev Rug</p>
        </div>
      </div>
      <div class="header-badges">
        <span id="badge-service" class="badge badge-live">● Memuat...</span>
        <span class="badge badge-tab">🖥️ Tab 2 Chrome 9223</span>
        <span id="badge-mode" class="badge badge-mode">🧪 Paper 0.5 SOL</span>
        <a href="http://127.0.0.1:4192" target="_blank" class="btn-link">Whale Hub (4192) ↗</a>
        <a href="https://gmgn.ai/sol/address/CM6dzYKMru3ewtoR737ZyesGfyFobc5tA9AJKYYrHCpG" target="_blank" class="btn-link">GMGN Dev ↗</a>
      </div>
    </header>

    <!-- Top Stats Grid -->
    <div class="stats-grid">
      <div class="card">
        <div class="stat-label">Target Dev Sindikat</div>
        <div class="stat-val mono" style="font-size: 18px;" id="stat-dev">CM6d...HCpG</div>
        <div class="stat-sub">Add: ~85 SOL | Meteora DYN2</div>
      </div>
      <div class="card">
        <div class="stat-label">Win Rate & Eksekusi</div>
        <div class="stat-val val-green" id="stat-winrate">0%</div>
        <div class="stat-sub" id="stat-trades-count">0 Trade Selesai</div>
      </div>
      <div class="card">
        <div class="stat-label">Total Realized PnL</div>
        <div class="stat-val val-purple mono" id="stat-pnl">0.000 SOL</div>
        <div class="stat-sub" id="stat-pnl-usd">$0.00 USD (Est.)</div>
      </div>
      <div class="card">
        <div class="stat-label">Aturan Batas Waktu</div>
        <div class="stat-val val-amber" id="stat-timeout">45 Detik</div>
        <div class="stat-sub">Wajib Exit Sebelum Detik 82</div>
      </div>
      <div class="card">
        <div class="stat-label">Target Profit (TP)</div>
        <div class="stat-val val-cyan" id="stat-tp">+35%</div>
        <div class="stat-sub">Entry Max T &le; 15s</div>
      </div>
    </div>

    <!-- Active Position / Radar Banner -->
    <div class="active-card" id="active-card-container">
      <div class="radar-idle" id="radar-idle-view">
        <div class="pulse-ring">📡</div>
        <div>
          <div class="radar-title">PEMINDAI AKTIF — MENUNGGU PELUNCURAN TOKEN BARU</div>
          <div class="radar-desc">
            Worker terhubung ke Tab 2 Chrome port 9223. Begitu Dev <span class="mono" style="color:#818cf8;">CM6dzYKM...</span> menyuntikkan likuiditas Add 85 SOL, bot akan instan entry di detik 5–10, lalu keluar di detik 25–45.
          </div>
        </div>
      </div>

      <div id="position-live-view" style="display: none;">
        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 12px;">
          <div>
            <div style="font-size: 13px; color: var(--accent-green); font-weight: 700; text-transform: uppercase;">🔥 Posisi Sedang Berjalan (Active Flash Scalp)</div>
            <div style="font-size: 22px; font-weight: 800; display: flex; align-items: center; gap: 8px;">
              <span id="pos-symbol">TOKEN</span>
              <span class="mono" style="font-size: 13px; color: var(--text-muted);" id="pos-mint">...</span>
            </div>
          </div>
          <div style="text-align: right;">
            <div style="font-size: 12px; color: var(--text-muted);">Live PnL</div>
            <div class="mono" style="font-size: 28px; font-weight: 800;" id="pos-pnl">+0.0%</div>
          </div>
        </div>

        <div class="pos-grid">
          <div class="pos-box">
            <div class="stat-label">Modal / Stake</div>
            <div class="stat-val mono" style="font-size: 16px;" id="pos-stake">0.50 SOL</div>
          </div>
          <div class="pos-box">
            <div class="stat-label">Entry vs Current Price</div>
            <div class="stat-val mono" style="font-size: 16px;" id="pos-prices">$0.00 -> $0.00</div>
          </div>
          <div class="pos-box">
            <div class="stat-label">Peak PnL Tercapai</div>
            <div class="stat-val mono val-green" style="font-size: 16px;" id="pos-peak">+0.0%</div>
          </div>
        </div>

        <div style="margin-top: 14px;">
          <div style="display: flex; justify-content: space-between; font-size: 12px; font-weight: 600;">
            <span>⏱️ Timer Tahan Posisi: <span id="pos-timer" class="mono">0s</span> / 45s</span>
            <span style="color: var(--accent-amber);">Hard Exit di Detik 45</span>
          </div>
          <div class="countdown-bar-wrap">
            <div class="countdown-bar-fill" id="pos-bar"></div>
          </div>
        </div>
      </div>
    </div>

    <!-- Main Grid: Completed Trades + Live Console -->
    <div class="main-layout">
      <!-- Left: Completed Trades -->
      <div class="card">
        <div style="display: flex; justify-content: space-between; align-items: center;">
          <h2 style="font-size: 16px; font-weight: 700;">Riwayat Eksekusi Flash Trade</h2>
          <span class="tag-pill" id="trades-counter">0 trade</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Token</th>
                <th>Waktu (WIB)</th>
                <th>Durasi</th>
                <th>Entry &rarr; Exit</th>
                <th>PnL %</th>
                <th>PnL (SOL)</th>
                <th>Alasan Keluar</th>
              </tr>
            </thead>
            <tbody id="trades-tbody">
              <tr>
                <td colspan="7" style="text-align: center; color: var(--text-muted); padding: 30px;">
                  Belum ada trade yang dieksekusi. Menunggu peluncuran token berikutnya...
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Right: Live Activity Console -->
      <div class="card">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
          <h2 style="font-size: 16px; font-weight: 700;">Live Worker Console</h2>
          <span class="badge badge-live" style="font-size: 10px; padding: 3px 8px;">Auto-scroll</span>
        </div>
        <div class="console-box" id="console-stream">
          <div style="color: var(--text-muted);">Menghubungkan ke log stream...</div>
        </div>
      </div>
    </div>
  </div>

  <script>
    function getApiUrl(endpoint) {
      let p = window.location.pathname;
      while (p.endsWith('/')) {
        p = p.slice(0, -1);
      }
      return (p || '') + endpoint;
    }

    async function updateDashboard() {
      try {
        const res = await fetch(getApiUrl('/api/state'));
        const data = await res.json();

        // 1. Service Badges
        const sBadge = document.getElementById('badge-service');
        if (data.service?.active) {
          sBadge.className = 'badge badge-live';
          sBadge.innerHTML = '● Worker Aktif (PID ' + (data.service.pid || '-') + ')';
        } else {
          sBadge.className = 'badge';
          sBadge.style.background = 'rgba(248, 113, 113, 0.15)';
          sBadge.style.color = 'var(--accent-red)';
          sBadge.innerHTML = '● Worker Non-Aktif';
        }

        const mBadge = document.getElementById('badge-mode');
        mBadge.innerHTML = (data.settings?.dryRun ? '🧪 Paper ' : '⚡ Real ') + (data.settings?.stakeSol || 0.5) + ' SOL';

        // 2. Top Stats
        const stats = data.stats || {};
        document.getElementById('stat-winrate').innerText = stats.winRate + '%';
        document.getElementById('stat-trades-count').innerText = stats.totalTrades + ' Trade (' + stats.winTrades + ' Win, ' + stats.lossTrades + ' Loss)';
        
        const pnlSign = stats.totalPnlSol >= 0 ? '+' : '';
        document.getElementById('stat-pnl').innerText = pnlSign + stats.totalPnlSol + ' SOL';
        document.getElementById('stat-pnl').className = 'stat-val mono ' + (stats.totalPnlSol >= 0 ? 'val-green' : 'stat-val');
        document.getElementById('stat-pnl-usd').innerText = pnlSign + '$' + stats.totalPnlUsd + ' USD';
        
        document.getElementById('stat-timeout').innerText = (data.settings?.hardTimeoutSeconds || 45) + ' Detik';
        document.getElementById('stat-tp').innerText = '+' + (data.settings?.takeProfitPercent || 35) + '%';

        // 3. Active Position vs Idle Radar
        const pos = data.activePosition;
        const idleView = document.getElementById('radar-idle-view');
        const liveView = document.getElementById('position-live-view');

        if (pos) {
          idleView.style.display = 'none';
          liveView.style.display = 'block';

          document.getElementById('pos-symbol').innerText = pos.symbol || 'TOKEN';
          document.getElementById('pos-mint').innerText = (pos.mint ? pos.mint.slice(0, 8) + '...' : '');
          document.getElementById('pos-stake').innerText = pos.stakeSol + ' SOL';
          document.getElementById('pos-prices').innerText = '$' + (pos.entryPriceUsd||0).toFixed(6) + ' -> $' + (pos.peakPriceUsd||0).toFixed(6);

          const curPnl = pos.peakPnlPercent || 0;
          const sign = curPnl >= 0 ? '+' : '';
          const pnlEl = document.getElementById('pos-pnl');
          pnlEl.innerText = sign + curPnl.toFixed(1) + '%';
          pnlEl.style.color = curPnl >= 0 ? 'var(--accent-green)' : 'var(--accent-red)';
          document.getElementById('pos-peak').innerText = '+' + (pos.peakPnlPercent || 0).toFixed(1) + '%';

          const elapsedSec = Math.floor((Date.now() - pos.entryTime) / 1000);
          document.getElementById('pos-timer').innerText = elapsedSec + 's';

          const pct = Math.min(100, Math.round((elapsedSec / (data.settings?.hardTimeoutSeconds || 45)) * 100));
          document.getElementById('pos-bar').style.width = pct + '%';
        } else {
          idleView.style.display = 'flex';
          liveView.style.display = 'none';
        }

        // 4. Completed Trades Table
        const tbody = document.getElementById('trades-tbody');
        const trades = data.trades || [];
        document.getElementById('trades-counter').innerText = trades.length + ' trade';

        if (trades.length > 0) {
          tbody.innerHTML = trades.map(t => {
            const sign = (t.pnlPercent || 0) >= 0 ? '+' : '';
            const pnlColor = (t.pnlPercent || 0) >= 0 ? 'var(--accent-green)' : 'var(--accent-red)';
            const tWib = new Date(t.entryTime).toLocaleTimeString('id-ID');
            
            let rClass = 'tag-pill';
            if (t.exitReason === 'TAKE_PROFIT') rClass += ' reason-tp';
            else if (t.exitReason === 'HARD_TIMEOUT_45S') rClass += ' reason-to';
            else if (t.exitReason === 'STOP_LOSS') rClass += ' reason-sl';

            return '<tr>' +
              '<td><strong>' + t.symbol + '</strong><br><span class="mono" style="font-size:10px; color:var(--text-muted);">' + (t.mint ? t.mint.slice(0, 6) + '...' : '') + '</span></td>' +
              '<td class="mono">' + tWib + '</td>' +
              '<td class="mono">' + (t.elapsedSeconds || 0) + 's</td>' +
              '<td class="mono" style="font-size:11px;">$' + (t.entryPriceUsd||0).toFixed(6) + ' &rarr; $' + (t.exitPriceUsd||0).toFixed(6) + '</td>' +
              '<td class="mono" style="color:' + pnlColor + '; font-weight:700;">' + sign + (t.pnlPercent||0).toFixed(1) + '%</td>' +
              '<td class="mono" style="color:' + pnlColor + '; font-weight:700;">' + sign + (t.pnlSol||0).toFixed(4) + ' SOL</td>' +
              '<td><span class="' + rClass + '">' + (t.exitReason || '-') + '</span></td>' +
            '</tr>';
          }).join('');
        }

        // 5. Console Stream
        const cBox = document.getElementById('console-stream');
        const logs = data.recentLogs || [];
        if (logs.length > 0) {
          cBox.innerHTML = logs.map(l => '<div class="log-line">' + escapeHtml(l) + '</div>').join('');
          cBox.scrollTop = cBox.scrollHeight;
        }
      } catch (err) {
        console.error('Update dashboard error:', err);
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
