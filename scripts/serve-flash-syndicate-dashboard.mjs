import { createServer } from 'node:http';
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import { buildTradePolicyAudit } from './flash-trade-policy-audit.mjs';
import { readJson, enrichTrade } from './flash-metadata.mjs';
import { guardConfig } from './flash-adaptive-guards.mjs';

const PORT = Number(process.env.FLASH_DASHBOARD_PORT ?? 4193);
const ROOT = process.cwd();
const DATA_DIR = join(ROOT, 'data', 'follower-flash');
const SETTINGS_FILE = join(DATA_DIR, 'flash-settings.json');
const MULTI_STATE_FILE = join(DATA_DIR, 'flash-multi-lane-state.json');
const TRADES_FILE = join(DATA_DIR, 'trades.jsonl');
const LOG_FILE = join(DATA_DIR, 'activity.log');
const WALLET_FILE = join(DATA_DIR, 'flash-wallet.json');
const POLICY_FILE = join(DATA_DIR, 'flash-adaptive-policy.json');
const POLICY_HISTORY_FILE = join(DATA_DIR, 'adaptive-policy-history.jsonl');

function safeReadJson(filePath, fallback) {
  try {
    if (existsSync(filePath)) {
      return JSON.parse(readFileSync(filePath, 'utf8'));
    }
  } catch {}
  return fallback;
}

const KNOWN_TOKENS = {
  '6JYcvBHHGUH6yrKkZKrDrDe9N3qd21kZ97KP2Ar1Ci2v': { name: 'flow state dog', symbol: 'アシㇼ' },
  'FUnjqihuKxXFU8mquKHfFo8Af2Kueh1VtgMste2onU4y': { name: 'Achicoin', symbol: 'ACHI' },
  'FaYd6UNd94tgtwGBc8WJ8xvdGbVy44R3NHoFHFWChs8b': { name: 'PORK', symbol: 'PORK' },
  '86JheRUEtPs1zRQKnwrRncdx3tWPY6PJgNJ2kMzrtWg5': { name: 'PORK', symbol: 'PORK' },
  'GS12U2Be922adWuuQNaJA4eYof4CGQt4QUZqz5QffV28': { name: 'PORK', symbol: 'PORK' },
  '89kLXRpFdkqfTBhpQDWr5Jk8wWPiq4Q5nkyk61M6Cc9B': { name: 'Kliptdotfun', symbol: 'KLIPT' },
  '96dqVNQFsRNKgdcCqytWBYRx93aCuLU8LSwvepDEMQp8': { name: 'Sirius', symbol: 'Sirius' },
  '26QPAmcKCJ6cVvDAu3EMg9FVZVzoDVWth5dijGxJzWTu': { name: 'SeaMod', symbol: 'SEAMOD' },
  'AuPYJ1BSrgiTDXL6tAew6wbDpxNrcvmXLUVp19E2VaMX': { name: 'wolfcoin', symbol: 'WOLF' },
  'HUTRsDCFLjLDg267Bcbe6fXEDiXK7N6BrR4qQV8b1TUu': { name: 'Nigga Its Over', symbol: 'NIO' },
  '6DCLhvae3eFHGA6YxKfb9ubsesVXnNfYF5EBx3WPocfn': { name: 'Nigga Its Over', symbol: 'NIO' },
  '3Gi4ee9kdEkQkf7gamTdMawqLYSuBJZkChSrxU7TJ3G6': { name: 'Nigga Its Over', symbol: 'NIO' },
  'BFiSQ7XzmwKhEnhikHYGAeGwieepqBp3Rv86MiKZ8R75': { name: 'The End', symbol: 'End' },
  '6wkuP5DEpwiNNYnmvFgMPrjEtm3K1AqKMHKb86Rr8fT2': { name: 'The End', symbol: 'End' },
  '4te5hUAz9LwKNQrpcJUPmGaBmX6KhHUCmVLeFyzN18Ri': { name: 'Justice For Ansem', symbol: 'Ansem' },
};

function safeReadJsonl(filePath, { deduplicateTrades = true } = {}) {
  try {
    if (existsSync(filePath)) {
      const content = readFileSync(filePath, 'utf8');
      const items = content
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => {
          try {
            const item = JSON.parse(l);
            if (item && item.mint && KNOWN_TOKENS[item.mint]) {
              if (!item.tokenName) item.tokenName = KNOWN_TOKENS[item.mint].name;
              if (!item.symbol || item.symbol === 'SYNDICATE') item.symbol = KNOWN_TOKENS[item.mint].symbol;
            }
            return item;
          } catch {
            return null;
          }
        })
        .filter(Boolean);

      if (!deduplicateTrades) return items;

      // Deduplicate by laneId + mint + entryTime (prefer records with non-zero pnl)
      const seen = new Map();
      for (const item of items) {
        const key = `${item.laneId}_${item.mint}_${item.entryTime}`;
        if (!seen.has(key)) {
          seen.set(key, item);
        } else {
          const prev = seen.get(key);
          if (prev.pnlPercent === 0 && item.pnlPercent !== 0) {
            seen.set(key, item);
          }
        }
      }
      return Array.from(seen.values());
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
    const multiState = safeReadJson(MULTI_STATE_FILE, { lanes: {} });
    const wallet = safeReadJson(WALLET_FILE, {
      wallet: null,
      balanceSol: null,
      solUsd: 140.0,
      reclaimableRentSol: 0,
      emptyAccountsCount: 0,
      sessionReady: false,
    });
    const metadataCache = readJson(join(DATA_DIR, 'token-metadata-cache.json'));
    const adaptiveGuards = { config: guardConfig(DATA_DIR), pending: readJson(join(DATA_DIR, 'adaptive-guard-state.json')).pendingPostRug || null };
    const policyHistory = safeReadJsonl(POLICY_HISTORY_FILE, { deduplicateTrades: false });
    const trades = safeReadJsonl(TRADES_FILE).reverse().map(trade => enrichTrade(trade, metadataCache)).map(trade => trade.laneId === 'lane5'
      ? { ...trade, adaptivePolicyAudit: buildTradePolicyAudit(trade, policyHistory) } : trade);
    const recentLogs = safeReadLastLogs(LOG_FILE, 60);
    const adaptivePolicy = safeReadJson(POLICY_FILE, multiState.adaptivePolicy || null);
    const adaptiveHistory = policyHistory.slice(-10).reverse();
    const isServiceActive = getServiceStatus();
    const pid = getServicePid();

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
        multiState,
        adaptivePolicy,
        adaptiveHistory,
        adaptiveGuards,
        trades,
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
    html, body { max-width: 100%; overflow-x: hidden; -webkit-tap-highlight-color: transparent; }

    .lane-btn {
      display: inline-flex; align-items: center; gap: 6px;
      background: #1e293b; color: #cbd5e1; padding: 6px 13px;
      border-radius: 6px; text-decoration: none; font-size: 0.78rem;
      font-weight: 600; border: 1px solid #334155; transition: all 0.2s;
      cursor: pointer;
    }
    .lane-btn:hover { background: #334155; color: #fff; }
    .lane-btn.active {
      background: #312e81; color: #e0e7ff; border-color: #6366f1;
      box-shadow: 0 0 10px rgba(99, 102, 241, 0.3);
    }
    .lane-btn.active.lane1 {
      background: #1e1b4b; color: #c7d2fe; border-color: #818cf8;
      box-shadow: 0 0 10px rgba(129, 140, 248, 0.3);
    }
    .lane-btn.active.lane2 {
      background: #083344; color: #a5f3fc; border-color: #06b6d4;
      box-shadow: 0 0 10px rgba(6, 182, 212, 0.3);
    }
    .lane-btn.active.lane3 {
      background: #064e3b; color: #a7f3d0; border-color: #10b981;
      box-shadow: 0 0 10px rgba(16, 185, 129, 0.3);
    }
    .lane-btn.active.lane4 {
      background: #4c1d95; color: #ede9fe; border-color: #a855f7;
      box-shadow: 0 0 10px rgba(168, 85, 247, 0.3);
    }
    .lane-btn.active.lane5 {
      background: #0f172a; color: #38bdf8; border-color: #38bdf8;
      box-shadow: 0 0 12px rgba(56, 189, 248, 0.35);
    }
    .panel-lane5-full {
      grid-column: 1 / -1;
      border-color: rgba(56, 189, 248, 0.45) !important;
      background: linear-gradient(180deg, rgba(14, 30, 56, 0.92), rgba(15, 23, 42, 0.96)) !important;
    }
    .adaptive-plan-box {
      background: rgba(15, 23, 42, 0.85);
      border: 1px solid rgba(56, 189, 248, 0.3);
      border-radius: 10px;
      padding: 10px 13px;
      margin-bottom: 12px;
      font-size: 0.78rem;
    }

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

    /* Autobuy Bar Simple & Clean */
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
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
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

    /* Wallet Bar with USD */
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

    /* Clean Simple Stake Input Bar */
    .simple-config-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 16px;
      background: #0b1120;
      border: 1px solid #1e293b;
      border-radius: 10px;
      padding: 14px 18px;
    }
    .cfg-group { display: flex; align-items: center; gap: 12px; }
    .cfg-label-clean { font-size: 0.82rem; font-weight: 700; color: #f8fafc; text-transform: uppercase; }
    .cfg-input-stake {
      background: #141e33;
      border: 1px solid #334155;
      color: #10b981;
      padding: 8px 14px;
      border-radius: 8px;
      font-size: 1.15rem;
      font-weight: 800;
      font-family: ui-monospace, monospace;
      width: 140px;
      outline: none;
    }
    .cfg-input-stake:focus { border-color: var(--emerald); }

    /* 2x2 Scenario Grid (4 Lanes A/B Comparison) */
    .scenarios-grid-3col {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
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

    .btn-stake-save {
      background: var(--primary);
      color: #fff;
      border: 1px solid var(--primary);
      border-radius: 6px;
      padding: 8px 16px;
      font-size: 0.84rem;
      font-weight: 700;
      cursor: pointer;
      transition: all 0.2s;
    }
    .btn-stake-save:hover { opacity: 0.9; }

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

    /* Mobile-First Responsive Adjustments (<= 768px & <= 480px) */
    .ws-divider { border-left: 1px solid #1e293b; padding-left: 14px; }
    .table-scroll-touch { overflow-x: auto; -webkit-overflow-scrolling: touch; }
    @media (max-width: 768px) {
      body { padding: 12px 10px 28px; }
      .header { gap: 10px; margin-bottom: 14px; padding-bottom: 12px; }
      .header-title h1 { font-size: 1.2rem; gap: 6px; flex-wrap: wrap; }
      .header-subtitle { font-size: 0.78rem; }
      .nav-group { width: 100%; gap: 6px; }
      .nav-btn { padding: 8px 11px; font-size: 0.78rem; min-height: 38px; justify-content: center; flex: 1 1 auto; }
      .live-badge { font-size: 0.7rem; padding: 5px 10px; }
      .autobuy-bar { padding: 14px 12px; margin-bottom: 16px; gap: 12px; }
      .autobuy-title { font-size: 0.9rem; flex-wrap: wrap; gap: 6px; }
      .autobuy-sub { font-size: 0.78rem; }
      .wallet-strip { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; padding: 12px; }
      .ws-divider { border-left: none; padding-left: 0; }
      .ws-item { flex-direction: column; align-items: flex-start; gap: 2px; min-width: 0; }
      .ws-val { font-size: 0.82rem; word-break: break-word; }
      .simple-config-row { flex-direction: column; align-items: stretch; gap: 10px; padding: 12px; }
      .cfg-group { flex-wrap: wrap; justify-content: space-between; gap: 8px; width: 100%; border-left: none !important; padding-left: 0 !important; }
      .cfg-label-clean { font-size: 0.76rem; width: 100%; }
      .cfg-input-stake { width: 120px !important; min-height: 42px; font-size: 1rem; padding: 8px 10px; }
      .btn-stake-save { width: 100%; min-height: 44px; font-size: 0.86rem; }
      .scenario-radio-grid { grid-template-columns: 1fr; gap: 8px; }
      .scenario-radio-card { padding: 12px; min-height: 52px; }
      .scenarios-grid-3col { grid-template-columns: 1fr; gap: 12px; margin-bottom: 16px; }
      .scenario-panel { padding: 13px 12px; gap: 10px; }
      .panel-title { flex-wrap: wrap; gap: 6px; font-size: 0.92rem; }
      .stat-mini-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
      .mini-stat { padding: 7px 8px; min-width: 0; }
      .mini-val { font-size: 0.92rem; overflow: hidden; text-overflow: ellipsis; }
      .mini-sub { font-size: 0.62rem; }
      .adaptive-plan-box { padding: 9px 10px; font-size: 0.75rem; }
      .history-card { padding: 12px; margin-bottom: 16px; }
      .lane-filter-group { padding: 8px !important; gap: 6px !important; }
      .lane-btn { padding: 7px 10px; font-size: 0.74rem; min-height: 36px; flex: 1 1 calc(50% - 6px); justify-content: center; }
      .pos-table th, .pos-table td { padding: 6px 6px; font-size: 0.73rem; }
      .console-box { height: 210px; font-size: 10.5px; padding: 9px; }
    }
    @media (max-width: 420px) {
      .wallet-strip { grid-template-columns: 1fr; }
      .lane-btn { flex: 1 1 100%; }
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
          Sistem Otomatis Front-Run Sindikat Bundler & Komparasi 5 Lane Paralel Bersamaan (termasuk Lane 5 AI Adaptive)
        </div>
      </div>
      <div class="nav-group">
        <span class="live-badge" id="sol-price-pill" style="background: rgba(56, 189, 248, 0.15); color: #38bdf8; border-color: rgba(56, 189, 248, 0.4);">⚡ SOL/USD: $--</span>
        <span class="live-badge"><span class="live-dot"></span> 5 LANE AKTIF</span>
        <button class="nav-btn active" onclick="setTimeWindow('all', this)">ALL</button>
        <button class="nav-btn" onclick="setTimeWindow('24h', this)">24H</button>
        <button class="nav-btn" onclick="setTimeWindow('8h', this)">8H</button>
        <button class="nav-btn" onclick="setTimeWindow('4h', this)">4H</button>
        <button class="nav-btn" onclick="setTimeWindow('1h', this)">1H</button>
        <a href="https://cr.bbliong.io/s" target="_blank" class="nav-btn">🕸️ Radar (/s) ↗</a>
        <a href="https://cr.bbliong.io/g" target="_blank" class="nav-btn">🏆 AP-GOLDEN (/g) ↗</a>
      </div>
    </header>

    <!-- Autobuy Bar (Dibuat Sangat Simpel & Bersih: Hanya Memasukkan Modal $) -->
    <div class="autobuy-bar">
      <div class="autobuy-top">
        <div>
          <div class="autobuy-title">
            <span>⚡ PENGATURAN AUTO-BUY ON-CHAIN (SIMPEL & ELEGAN)</span>
            <span id="ab-status-pill" class="status-pill status-dryrun">STATUS: DRY_RUN</span>
          </div>
          <div class="autobuy-sub">
            Kelima lane berjalan <strong>paralel bersamaan</strong> sebagai komparasi A/B test live. Pilih mode eksekusi nyata untuk menentukan lane mana yang menembak saldo on-chain.
          </div>
        </div>
      </div>

      <!-- Wallet & Rent Strip (Dollar $ & SOL) -->
      <div class="wallet-strip">
        <div class="ws-item">
          <span class="ws-label">💳 Wallet Aktif:</span>
          <span class="ws-val val-primary" id="wb-address">Mencari sesi...</span>
        </div>
        <div class="ws-item ws-divider">
          <span class="ws-label">Saldo Wallet:</span>
          <span class="ws-val val-emerald" id="wb-balance">$0.00 USD (0.0000 SOL)</span>
        </div>
        <div class="ws-item ws-divider">
          <span class="ws-label">Rent Tersandera:</span>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <span class="ws-val val-amber" id="wb-rent">$0.00 USD (0.0000 SOL)</span>
            <button id="btn-reclaim-rent" onclick="triggerReclaimRent()" class="btn-stake-save" style="width:auto; min-height:30px; padding: 3px 10px; font-size: 0.74rem; background: #eab308; color: #000; border: none;" title="Tutup token account kosong dan kembalikan SOL rent">
              ♻️ Reclaim
            </button>
          </div>
        </div>
        <div class="ws-item ws-divider">
          <span class="ws-label">Sistem Paralel:</span>
          <span class="ws-val val-cyan" style="font-size: 0.8rem;">5 Lane Simultan</span>
        </div>
      </div>

      <!-- Simple Stake Input Bar -->
      <div class="simple-config-row">
        <div class="cfg-group">
          <span class="cfg-label-clean">💵 Modal per Entry ($ USD):</span>
          <input type="number" id="cfg-stake-usd" class="cfg-input-stake" step="0.05" min="0.1" max="1000" value="0.25" oninput="syncSolEquivalent(this.value)">
          <span style="font-size: 0.8rem; color: #94a3b8;" id="disp-stake-sol-eq">(≈ 0.0035 SOL)</span>
        </div>
        <div class="cfg-group" style="border-left: 1px solid #1e293b; padding-left: 14px;">
          <span class="cfg-label-clean">🛡️ Batas Maks Real Buy:</span>
          <input type="number" id="cfg-max-real-buys" class="cfg-input-stake" style="width: 80px;" min="0" max="999" value="0" placeholder="0 = ∞">
          <span style="font-size: 0.8rem; color: #38bdf8;" id="disp-real-buys-counter">(0 Dieksekusi · Unlimited ∞)</span>
          <button type="button" onclick="resetRealBuysCounter()" style="background: rgba(255,255,255,0.06); border: 1px solid #475569; color: #94a3b8; font-size: 0.72rem; padding: 2px 7px; border-radius: 4px; cursor: pointer; margin-left: 6px;" title="Reset hitungan Real Buy ke 0">🔄 Reset</button>
        </div>
        <button onclick="saveSimpleSettings()" class="btn-stake-save">
          💾 Simpan Konfigurasi
        </button>
      </div>

      <!-- Mode Selector Radio Cards -->
      <div class="scenario-radio-grid">
        <div class="scenario-radio-card active" id="card-dryrun" onclick="setExecutionMode('DRY_RUN')">
          <div class="radio-circle"><div class="radio-circle-inner"></div></div>
          <div>
            <div style="font-size: 0.84rem; font-weight: 700; color: #f8fafc;">🧪 DRY-RUN (Semua 3 Lane Paralel)</div>
            <div style="font-size: 0.72rem; color: #94a3b8;">Simulasi rute AMM nyata modal $5.00, resiko $0</div>
          </div>
        </div>

        <div class="scenario-radio-card" id="card-real-l1" onclick="setExecutionMode('lane1')">
          <div class="radio-circle"><div class="radio-circle-inner"></div></div>
          <div>
            <div style="font-size: 0.84rem; font-weight: 700; color: var(--emerald);">⚡ REAL AUTO-BUY (Lane 1 Scalper)</div>
            <div style="font-size: 0.72rem; color: #94a3b8;">Beli nyata di Lane 1, Lane 2 & 3 tetap paralel dry-run</div>
          </div>
        </div>

        <div class="scenario-radio-card" id="card-real-l2" onclick="setExecutionMode('lane2')">
          <div class="radio-circle"><div class="radio-circle-inner"></div></div>
          <div>
            <div style="font-size: 0.84rem; font-weight: 700; color: #a855f7;">🚀 REAL AUTO-BUY (Lane 2 Moonbag)</div>
            <div style="font-size: 0.72rem; color: #94a3b8;">Beli nyata di Lane 2 (60s hold/trail), Lane 1 & 3 dry-run</div>
          </div>
        </div>

        <div class="scenario-radio-card" id="card-real-l3" onclick="setExecutionMode('lane3')">
          <div class="radio-circle"><div class="radio-circle-inner"></div></div>
          <div>
            <div style="font-size: 0.84rem; font-weight: 700; color: var(--cyan);">🛡️ REAL AUTO-BUY (Lane 3 Sentinel Guard)</div>
            <div style="font-size: 0.72rem; color: #94a3b8;">Beli nyata di Lane 3 (<100ms dump guard), lane lain dry-run</div>
          </div>
        </div>

        <div class="scenario-radio-card" id="card-real-l4" onclick="setExecutionMode('lane4')">
          <div class="radio-circle"><div class="radio-circle-inner"></div></div>
          <div>
            <div style="font-size: 0.84rem; font-weight: 700; color: #c084fc;">🧪 REAL AUTO-BUY (Lane 4 No-Stale-Dev)</div>
            <div style="font-size: 0.72rem; color: #94a3b8;">Beli nyata di Lane 4 (abaikan stale Dev 100% jika LP >55%), lane lain dry-run</div>
          </div>
        </div>

        <div class="scenario-radio-card" id="card-real-l5" onclick="setExecutionMode('lane5')">
          <div class="radio-circle"><div class="radio-circle-inner"></div></div>
          <div>
            <div style="font-size: 0.84rem; font-weight: 700; color: #38bdf8;">🧠 REAL AUTO-BUY (Lane 5 AI Adaptive)</div>
            <div style="font-size: 0.72rem; color: #94a3b8;">Beli nyata di Lane 5 (parameter adaptif direview AI tiap 15m), lane lain dry-run</div>
          </div>
        </div>

        <div class="scenario-radio-card" id="card-off" onclick="setExecutionMode('OFF')">
          <div class="radio-circle"><div class="radio-circle-inner"></div></div>
          <div>
            <div style="font-size: 0.84rem; font-weight: 700; color: #94a3b8;">⛔ NONAKTIF (OFF)</div>
            <div style="font-size: 0.72rem; color: #64748b;">Hentikan pemantauan dan pembelian token baru</div>
          </div>
        </div>
      </div>
    </div>

    <!-- 🏆 3-COLUMNS SCENARIO CARDS GRID (Paralel Bersamaan Persis add-fol/golden) -->
    <div class="scenarios-grid-3col">
      <!-- Lane 1: Primary Flash Scalper -->
      <div class="scenario-panel" id="panel-lane1">
        <div class="panel-header">
          <div class="panel-title">
            <span>⚡ Lane 1: Flash Front-Run Scalper</span>
            <span class="status-pill status-real" id="l1-mode-pill">SCALPER +35%</span>
          </div>
          <div class="panel-desc">
            Fast entry paralel + Two-Tier SL Mode B (Soft SL -15% + 6s Shakeout Watch, Hard SL -28%). Take Profit +35%, timeout 45s (Mode A) / 60s (Mode B).
          </div>
        </div>

        <div class="stat-mini-grid">
          <div class="mini-stat">
            <div class="mini-label">Modal Lane</div>
            <div class="mini-val mono val-primary" id="l1-stake">$5.00</div>
            <div class="mini-sub">Inflow: 85 SOL</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Win Rate</div>
            <div class="mini-val val-emerald" id="l1-winrate">0%</div>
            <div class="mini-sub" id="l1-trades-count">0 Trade</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Realized PnL</div>
            <div class="mini-val mono val-emerald" id="l1-pnl">+$0.00</div>
            <div class="mini-sub" id="l1-pnl-sol">+0.000 SOL</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Net (After Fee)</div>
            <div class="mini-val mono val-emerald" id="l1-net-pnl">+$0.00</div>
            <div class="mini-sub" id="l1-net-fee">Fee: -$0.00</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label" id="l1-sim-label">Sim $5 (Price 2)</div>
            <div class="mini-val mono val-emerald" id="l1-sim-pnl">+$0.00</div>
            <div class="mini-sub" id="l1-sim-sub">Gross +$0 · Fee -$0</div>
          </div>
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
            <div class="empty-hint">Menunggu peluncuran token dev...</div>
          </div>
        </div>
      </div>

      <!-- Lane 2: Moonbag Trailing Runner -->
      <div class="scenario-panel" id="panel-lane2">
        <div class="panel-header">
          <div class="panel-title">
            <span>🚀 Lane 2: Moonbag Trailing Runner</span>
            <span class="status-pill status-dryrun" id="l2-mode-pill">TRAILING RUNNER</span>
          </div>
          <div class="panel-desc">
            Berjalan paralel + Two-Tier SL Mode B (6s Shakeout Watch, Hard SL -28%). Trailing stop 8% post-25%, target +100%, timeout 60s (Mode A) / 90s (Mode B).
          </div>
        </div>

        <div class="stat-mini-grid">
          <div class="mini-stat">
            <div class="mini-label">Modal Lane</div>
            <div class="mini-val mono val-primary" id="l2-stake">$5.00</div>
            <div class="mini-sub">Trailing: 8% post-25%</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Win Rate</div>
            <div class="mini-val val-cyan" id="l2-winrate">0%</div>
            <div class="mini-sub" id="l2-trades-count">0 Trade</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Realized PnL</div>
            <div class="mini-val mono val-cyan" id="l2-pnl">+$0.00</div>
            <div class="mini-sub" id="l2-pnl-sol">+0.000 SOL</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Net (After Fee)</div>
            <div class="mini-val mono val-cyan" id="l2-net-pnl">+$0.00</div>
            <div class="mini-sub" id="l2-net-fee">Fee: -$0.00</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label" id="l2-sim-label">Sim $5 (Price 2)</div>
            <div class="mini-val mono val-cyan" id="l2-sim-pnl">+$0.00</div>
            <div class="mini-sub" id="l2-sim-sub">Gross +$0 · Fee -$0</div>
          </div>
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
            <span class="status-pill status-off" id="l3-mode-pill" style="color: #10b981; border-color: rgba(16, 185, 129, 0.4);">ZERO-LAG GUARD</span>
          </div>
          <div class="panel-desc">
            Berjalan paralel. Zero-Lag Dump Protector + Emergency LP Remove (<100ms). Target TP cepat +14% (0-rug harvester), SL -12%, timeout 18 detik.
          </div>
        </div>

        <div class="stat-mini-grid">
          <div class="mini-stat">
            <div class="mini-label">Modal Lane</div>
            <div class="mini-val mono val-primary" id="l3-stake">$5.00</div>
            <div class="mini-sub">Exit Cepat: 18s</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Win Rate</div>
            <div class="mini-val val-amber" id="l3-winrate">0%</div>
            <div class="mini-sub" id="l3-trades-count">0 Trade</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Realized PnL</div>
            <div class="mini-val mono val-amber" id="l3-pnl">+$0.00</div>
            <div class="mini-sub" id="l3-pnl-sol">+0.000 SOL</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Net (After Fee)</div>
            <div class="mini-val mono val-amber" id="l3-net-pnl">+$0.00</div>
            <div class="mini-sub" id="l3-net-fee">Fee: -$0.00</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label" id="l3-sim-label">Sim $5 (Price 2)</div>
            <div class="mini-val mono val-amber" id="l3-sim-pnl">+$0.00</div>
            <div class="mini-sub" id="l3-sim-sub">Gross +$0 · Fee -$0</div>
          </div>
        </div>

        <!-- Open Positions -->
        <div class="sub-section">
          <h5>🟡 Posisi Sedang Berjalan (<span id="l3-open-count">0</span>)</h5>
          <div id="l3-open-container">
            <div class="empty-hint">Tidak ada posisi terbuka</div>
          </div>
        </div>

        <!-- Recent Logs -->
        <div class="sub-section">
          <h5>📜 Aktivitas Terkini Lane 3</h5>
          <div id="l3-recent-logs" style="font-size: 0.74rem;">
            <div class="empty-hint">Pemindai berjalan normal.</div>
          </div>
        </div>
      </div>

      <!-- Lane 4: Scalper No-Stale-Dev (A/B Test) -->
      <div class="scenario-panel" id="panel-lane4">
        <div class="panel-header">
          <div class="panel-title">
            <span>🧪 Lane 4: Scalper No-Stale-Dev</span>
            <span class="status-pill status-off" id="l4-mode-pill" style="color: #c084fc; border-color: rgba(168, 85, 247, 0.45);">A/B NO-DEV-STALE</span>
          </div>
          <div class="panel-desc">
            A/B test langsung vs Lane 1 (TP +35%, SL -15%, Timeout 45s, Stall +4s). Mengabaikan false-reject DEV_HOLDING 100% jika LP on-chain >55%. Bisa dipilih untuk Real Auto-Buy.
          </div>
        </div>

        <div class="stat-mini-grid">
          <div class="mini-stat">
            <div class="mini-label">Modal Lane</div>
            <div class="mini-val mono val-primary" id="l4-stake">$5.00</div>
            <div class="mini-sub">A/B vs Lane 1 (+35% TP)</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Win Rate</div>
            <div class="mini-val val-amber" id="l4-winrate">0%</div>
            <div class="mini-sub" id="l4-trades-count">0 Trade</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Realized PnL</div>
            <div class="mini-val mono val-amber" id="l4-pnl">+$0.00</div>
            <div class="mini-sub" id="l4-pnl-sol">+0.000 SOL</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Net (After Fee)</div>
            <div class="mini-val mono val-amber" id="l4-net-pnl">+$0.00</div>
            <div class="mini-sub" id="l4-net-fee">Fee: -$0.00</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label" id="l4-sim-label">Sim $5 (Price 2)</div>
            <div class="mini-val mono val-amber" id="l4-sim-pnl">+$0.00</div>
            <div class="mini-sub" id="l4-sim-sub">Gross +$0 · Fee -$0</div>
          </div>
        </div>

        <!-- Open Positions -->
        <div class="sub-section">
          <h5>🟡 Posisi Sedang Berjalan (<span id="l4-open-count">0</span>)</h5>
          <div id="l4-open-container">
            <div class="empty-hint">Tidak ada posisi terbuka</div>
          </div>
        </div>

        <!-- Recent Logs -->
        <div class="sub-section">
          <h5>📜 Aktivitas Terkini Lane 4</h5>
          <div id="l4-recent-logs" style="font-size: 0.74rem;">
            <div class="empty-hint">Menunggu sinyal A/B Lane 4...</div>
          </div>
        </div>
      </div>

      <!-- Lane 5: AI Adaptive Regime (15-Minute Supervised) -->
      <div class="scenario-panel panel-lane5-full" id="panel-lane5">
        <div class="panel-header">
          <div class="panel-title">
            <span>🧠 Lane 5: AI Adaptive Regime (15m Auto-Review)</span>
            <span class="status-pill status-dryrun" id="l5-mode-pill" style="color: #38bdf8; border-color: rgba(56, 189, 248, 0.5);">🧠 ADAPTIVE</span>
          </div>
          <div class="panel-desc" id="l5-desc">
            Parameter (TP, Trailing Stop, Timeout, PoolCap, Standby) disetel ulang otomatis setiap 15 menit oleh AI Supervisor sesuai rezim Dev/Lead terbaru.
          </div>
        </div>

        <div class="adaptive-plan-box" id="l5-policy-box">
          <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px; margin-bottom:6px;">
            <div>
              <span style="color:#94a3b8; font-weight:700;">Regime Aktif:</span>
              <span id="l5-regime-badge" class="tag-pill" style="background:rgba(56,189,248,0.18); color:#38bdf8; border:1px solid #0284c7; margin-left:6px;">LOADING...</span>
            </div>
            <div class="mono" style="font-size:0.73rem; color:#94a3b8;" id="l5-review-time">Update: - · Next: -</div>
          </div>
          <div style="color:#e2e8f0; margin-bottom:4px;" id="l5-plan-summary">Memuat rencana adaptif...</div>
          <div style="color:#94a3b8; font-size:0.74rem;" id="l5-plan-reason"></div>
        </div>

        <div class="stat-mini-grid">
          <div class="mini-stat">
            <div class="mini-label">Modal Lane</div>
            <div class="mini-val mono val-primary" id="l5-stake">$5.00</div>
            <div class="mini-sub" id="l5-param-sub">FAST_RUG_DEFENSE</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Win Rate</div>
            <div class="mini-val val-cyan" id="l5-winrate">0%</div>
            <div class="mini-sub" id="l5-trades-count">0 Trade</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Realized PnL</div>
            <div class="mini-val mono val-cyan" id="l5-pnl">+$0.00</div>
            <div class="mini-sub" id="l5-pnl-sol">+0.000 SOL</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label">Net (After Fee)</div>
            <div class="mini-val mono val-cyan" id="l5-net-pnl">+$0.00</div>
            <div class="mini-sub" id="l5-net-fee">Fee: -$0.00</div>
          </div>
          <div class="mini-stat">
            <div class="mini-label" id="l5-sim-label">Sim $5 (Price 2)</div>
            <div class="mini-val mono val-cyan" id="l5-sim-pnl">+$0.00</div>
            <div class="mini-sub" id="l5-sim-sub">Gross +$0 · Fee -$0</div>
          </div>
        </div>

        <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap:12px;">
          <div class="sub-section" style="margin-bottom:0;">
            <h5>🟡 Posisi Sedang Berjalan (<span id="l5-open-count">0</span>)</h5>
            <div id="l5-open-container">
              <div class="empty-hint">Tidak ada posisi terbuka</div>
            </div>
          </div>

          <div class="sub-section" style="margin-bottom:0;">
            <h5>📜 Aktivitas & Riwayat Plan AI 15m</h5>
            <div id="l5-recent-logs" style="font-size: 0.74rem;">
              <div class="empty-hint">Menunggu sinyal Lane 5...</div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Riwayat Transaksi Selesai (Semua Lane Ditampilkan dengan Badge) -->
    <div class="history-card">
      <div class="history-header" style="flex-direction: column; gap: 14px; align-items: stretch;">
        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;">
          <div>
            <h2 style="font-size: 1.1rem; font-weight: 700; color: #f8fafc;">
              ✅ Riwayat Lengkap Eksekusi Flash Trade (Komparasi Multi-Lane)
            </h2>
            <div style="font-size: 0.8rem; color: #94a3b8; margin-top: 2px;">
              Menampilkan data kuotasi swap AMM asli dalam Dollar ($ USD), durasi hold, dan alasan exit per skenario
            </div>
          </div>
          <span class="tag-pill reason-tp" id="history-counter">0 trade</span>
        </div>

        <!-- Lane Filter Bar -->
        <div class="lane-filter-group" style="display: flex; gap: 8px; flex-wrap: wrap; align-items: center; background: #0b1120; padding: 8px 12px; border-radius: 10px; border: 1px solid #1e293b;">
          <span style="font-size: 0.78rem; font-weight: 700; color: #94a3b8; margin-right: 4px; display: inline-flex; align-items: center; gap: 4px;">
            <span>🎯</span> Filter Lane:
          </span>
          <button class="lane-btn active" id="filter-lane-all" onclick="setLaneFilter('all', this)">
            🌐 Semua Lane (<span id="count-lane-all">0</span>)
          </button>
          <button class="lane-btn" id="filter-lane-lane1" onclick="setLaneFilter('lane1', this)">
            ⚡ Lane 1: Scalper 45s (<span id="count-lane-lane1">0</span>)
          </button>
          <button class="lane-btn" id="filter-lane-lane2" onclick="setLaneFilter('lane2', this)">
            🚀 Lane 2: Moonbag 60s (<span id="count-lane-lane2">0</span>)
          </button>
          <button class="lane-btn" id="filter-lane-lane3" onclick="setLaneFilter('lane3', this)">
            🛡️ Lane 3: Sentinel 18s (<span id="count-lane-lane3">0</span>)
          </button>
          <button class="lane-btn" id="filter-lane-lane4" onclick="setLaneFilter('lane4', this)">
            🧪 Lane 4: No-Stale-Dev (<span id="count-lane-lane4">0</span>)
          </button>
          <button class="lane-btn" id="filter-lane-lane5" onclick="setLaneFilter('lane5', this)">
            🧠 Lane 5: AI Adaptive (<span id="count-lane-lane5">0</span>)
          </button>
        </div>

        <!-- Multiple Simulation Pricing Bar (Price 1 Actual vs Price 2 Compound Bankroll) -->
        <div style="display:flex; gap:10px; flex-wrap:wrap; align-items:center; justify-content:space-between; background:#0b1120; padding:10px 14px; border-radius:10px; border:1px solid rgba(56,189,248,0.28);">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <span style="font-size:0.78rem; font-weight:700; color:#38bdf8;">🎛️ Simulasi Price 2 (Compound):</span>
            <span style="font-size:0.74rem; color:#94a3b8;"><strong>Price 1</strong> = Setting Asli</span>
            <span style="color:#475569;">|</span>
            <span style="font-size:0.74rem; color:#10b981; font-weight:700;">Modal Awal ($):</span>
            <input type="number" id="sim-bankroll-input" value="20" min="1" max="10000" step="1" onchange="setSimBankroll(this.value)" style="background:#141e33; border:1px solid #334155; color:#10b981; padding:4px 8px; border-radius:6px; width:72px; font-weight:800; font-family:ui-monospace, monospace;" />
            <button class="lane-btn" onclick="setSimBankroll(10)">$10</button>
            <button class="lane-btn" onclick="setSimBankroll(20)">$20</button>
            <button class="lane-btn" onclick="setSimBankroll(50)">$50</button>
            <button class="lane-btn" onclick="setSimBankroll(100)">$100</button>
            <span style="color:#475569;">|</span>
            <span style="font-size:0.74rem; color:#38bdf8; font-weight:700;">Bet / Trade (%):</span>
            <input type="number" id="sim-compound-pct-input" value="5" min="1" max="100" step="0.5" onchange="setSimCompoundPct(this.value)" style="background:#141e33; border:1px solid #334155; color:#38bdf8; padding:4px 8px; border-radius:6px; width:64px; font-weight:800; font-family:ui-monospace, monospace;" />
            <button class="lane-btn" onclick="setSimCompoundPct(2.5)">2.5%</button>
            <button class="lane-btn" onclick="setSimCompoundPct(5)">5%</button>
            <button class="lane-btn" onclick="setSimCompoundPct(10)">10%</button>
            <button class="lane-btn" onclick="setSimCompoundPct(15)">15%</button>
            <button class="lane-btn" onclick="setSimCompoundPct(25)">25%</button>
            <span style="color:#475569;">|</span>
            <span style="font-size:0.74rem; color:#f59e0b; font-weight:700;">Min Bet ($):</span>
            <input type="number" id="sim-min-bet-input" value="0.25" min="0.1" max="50" step="0.05" onchange="setSimMinOrder(this.value)" style="background:#141e33; border:1px solid #334155; color:#f59e0b; padding:4px 8px; border-radius:6px; width:64px; font-weight:800; font-family:ui-monospace, monospace;" />
            <label style="display:flex; align-items:center; gap:4px; font-size:0.72rem; color:#cbd5e1; cursor:pointer; margin-left:4px;" title="Cadangkan ~0.00204 SOL untuk sewa ATA agar tidak gagal tx saat saldo tipis">
              <input type="checkbox" id="sim-rent-guard-chk" checked onchange="setSimRentGuard(this.checked)" /> Rent Buffer
            </label>
          </div>
          <div style="font-size:0.72rem; color:#64748b;" id="sim-fee-note">
            Replay kronologis + Gas asli (pri+tip+base) + 1%/2% Swap Fee — berhenti otomatis bila saldo &lt; Min Bet + Gas
          </div>
        </div>
      </div>

      <div class="table-scroll-touch">
        <table class="pos-table" style="font-size: 0.82rem; min-width: 820px;">
          <thead>
            <tr>
              <th>Skenario Lane</th>
              <th>Token & GMGN</th>
              <th>Entry / Exit (WIB)</th>
              <th>Durasi</th>
              <th>Entry &rarr; Exit Price ($)</th>
              <th>Modal ($ USD)</th>
              <th>PnL %</th>
              <th>Realized PnL ($ USD)</th>
              <th>Net After Fee (Price 1)</th>
              <th id="th-sim-price2">Compound $20 (Price 2)</th>
              <th>Alasan Exit</th>
              <th>Rules Adaptive per Trade</th>
            </tr>
          </thead>
          <tbody id="history-tbody">
            <tr>
              <td colspan="12" style="text-align: center; color: #64748b; padding: 30px;">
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
    let activeLaneFilter = 'all';
    window._lastData = null;
    let liveSolUsd = 140.0;
    let simBankrollUsd = Number(localStorage.getItem('flash_sim_bankroll_usd') || 20.0);
    if (!Number.isFinite(simBankrollUsd) || simBankrollUsd < 1) simBankrollUsd = 20.0;
    let simCompoundPct = Number(localStorage.getItem('flash_sim_compound_pct') || 5.0);
    if (!Number.isFinite(simCompoundPct) || simCompoundPct <= 0) simCompoundPct = 5.0;
    let simMinOrderUsd = Number(localStorage.getItem('flash_sim_min_order_usd') || 0.25);
    if (!Number.isFinite(simMinOrderUsd) || simMinOrderUsd < 0.05) simMinOrderUsd = 0.25;
    let simRentGuard = localStorage.getItem('flash_sim_rent_guard') !== 'false';

    function setSimBankroll(val) {
      const n = Number(val);
      if (!Number.isFinite(n) || n < 1) return;
      simBankrollUsd = n;
      try { localStorage.setItem('flash_sim_bankroll_usd', String(n)); } catch {}
      const inp = document.getElementById('sim-bankroll-input');
      if (inp) inp.value = String(n);
      if (window._lastData) renderDashboardData(window._lastData);
    }

    function setSimCompoundPct(val) {
      const n = Number(val);
      if (!Number.isFinite(n) || n < 0.5 || n > 100) return;
      simCompoundPct = n;
      try { localStorage.setItem('flash_sim_compound_pct', String(n)); } catch {}
      const inp = document.getElementById('sim-compound-pct-input');
      if (inp) inp.value = String(n);
      if (window._lastData) renderDashboardData(window._lastData);
    }

    function setSimMinOrder(val) {
      const n = Number(val);
      if (!Number.isFinite(n) || n < 0.05) return;
      simMinOrderUsd = n;
      try { localStorage.setItem('flash_sim_min_order_usd', String(n)); } catch {}
      const inp = document.getElementById('sim-min-bet-input');
      if (inp) inp.value = String(n);
      if (window._lastData) renderDashboardData(window._lastData);
    }

    function setSimRentGuard(checked) {
      simRentGuard = Boolean(checked);
      try { localStorage.setItem('flash_sim_rent_guard', simRentGuard ? 'true' : 'false'); } catch {}
      if (window._lastData) renderDashboardData(window._lastData);
    }

    function simulatePrice2Compound(laneTrades, settings, solUsd) {
      const sorted = [...(laneTrades || [])].sort((a, b) => Number(a.entryTime || 0) - Number(b.entryTime || 0));
      const cfgPri = Number(settings?.priorityFeeSol ?? 0.0001);
      const cfgTip = Number(settings?.tipFeeSol ?? 0.0001);
      const txFeePerTxUsd = (cfgPri + cfgTip + 0.000025) * solUsd;
      const rentBufferUsd = simRentGuard ? (0.00204 * solUsd) : 0;
      let bal = simBankrollUsd;
      let minBal = simBankrollUsd;
      let peakBal = simBankrollUsd;
      let totalFeeUsd = 0;
      let totalGrossUsd = 0;
      let tradesExecuted = 0;
      let busted = false;
      let bustedAtIdx = null;
      let bustedAtTimeWib = null;
      let bustedSymbol = null;
      const byTrade = new Map();

      for (let i = 0; i < sorted.length; i++) {
        const t = sorted[i];
        const minRequired = simMinOrderUsd + txFeePerTxUsd + (simMinOrderUsd * 0.01) + rentBufferUsd;
        if (busted || bal < minRequired) {
          if (!busted) {
            busted = true;
            bustedAtIdx = i + 1;
            const dObj = new Date(t.entryTime);
            bustedAtTimeWib = dObj.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: '2-digit' }) + ' ' + dObj.toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false });
            bustedSymbol = (t.symbol && t.symbol !== 'SYNDICATE') ? t.symbol : (t.tokenName || 'Token');
          }
          byTrade.set(t, { status: 'BUSTED_SKIP', balBefore: bal, balAfter: bal, betUsd: 0, grossUsd: 0, feeUsd: 0, netUsd: 0, netPct: 0, tradeNo: i + 1 });
          continue;
        }

        const pnlPct = Number(t.pnlPercent || 0);
        const isRug = pnlPct <= -99 || Number(t.exitPriceUsd || 0) === 0 || (t.exitReason && (t.exitReason.includes('RUG') || t.exitReason === 'DEV_EARLY_REMOVE'));
        const txCnt = isRug ? 1 : 2;
        const gasUsd = txCnt * txFeePerTxUsd;
        const maxSafeBet = Math.max(simMinOrderUsd, (bal - txFeePerTxUsd - rentBufferUsd) / 1.01);
        const betUsd = Math.min(maxSafeBet, Math.max(simMinOrderUsd, bal * (simCompoundPct / 100)));
        const grossUsd = (pnlPct / 100) * betUsd;
        const swapFeeUsd = betUsd * (isRug ? 0.01 : 0.02);
        const feeUsd = gasUsd + swapFeeUsd;
        const netUsd = grossUsd - feeUsd;
        const balBefore = bal;
        bal = Math.max(0, balBefore + netUsd);
        tradesExecuted++;
        totalFeeUsd += feeUsd;
        totalGrossUsd += grossUsd;
        if (bal > peakBal) peakBal = bal;
        if (bal < minBal) minBal = bal;

        byTrade.set(t, {
          status: 'OK',
          tradeNo: i + 1,
          balBefore,
          balAfter: bal,
          betUsd,
          grossUsd,
          feeUsd,
          netUsd,
          netPct: betUsd > 0 ? (netUsd / betUsd) * 100 : 0,
        });
      }

      const netTotalUsd = bal - simBankrollUsd;
      const roiPct = simBankrollUsd > 0 ? (netTotalUsd / simBankrollUsd) * 100 : 0;
      return {
        initBankroll: simBankrollUsd,
        compoundPct: simCompoundPct,
        finalBal: bal,
        minBal,
        peakBal,
        totalFeeUsd,
        totalGrossUsd,
        netTotalUsd,
        roiPct,
        tradesExecuted,
        totalTrades: sorted.length,
        busted,
        bustedAtIdx,
        bustedAtTimeWib,
        bustedSymbol,
        byTrade,
      };
    }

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

    function setLaneFilter(lane, btn) {
      activeLaneFilter = lane;
      document.querySelectorAll('.lane-filter-group .lane-btn').forEach(b => {
        b.classList.remove('active', 'lane1', 'lane2', 'lane3', 'lane4', 'lane5');
      });
      if (btn) {
        btn.classList.add('active');
        if (lane === 'lane1') btn.classList.add('lane1');
        else if (lane === 'lane2') btn.classList.add('lane2');
        else if (lane === 'lane3') btn.classList.add('lane3');
        else if (lane === 'lane4') btn.classList.add('lane4');
        else if (lane === 'lane5') btn.classList.add('lane5');
      }
      if (window._lastData) renderDashboardData(window._lastData);
    }

    function syncSolEquivalent(val) {
      const usd = parseFloat(val);
      if (!isNaN(usd) && usd > 0 && liveSolUsd > 0) {
        document.getElementById('disp-stake-sol-eq').innerText = '(≈ ' + (usd / liveSolUsd).toFixed(4) + ' SOL)';
      }
    }

    async function setExecutionMode(mode) {
      let isDry = true;
      let isEnabled = true;
      let activeRealLane = 'lane1';

      if (mode === 'OFF') {
        isEnabled = false;
        isDry = true;
      } else if (mode === 'DRY_RUN') {
        isEnabled = true;
        isDry = true;
      } else if (mode === 'lane1' || mode === 'lane2' || mode === 'lane3' || mode === 'lane4' || mode === 'lane5') {
        if (!confirm('⚠️ PERINGATAN: Mengaktifkan REAL AUTO-BUY untuk ' + mode.toUpperCase() + '?\\nBot akan menembak transaksi swap on-chain menggunakan saldo nyata wallet!')) return;
        isEnabled = true;
        isDry = false;
        activeRealLane = mode;
      }

      try {
        const res = await fetch(getApiUrl('/api/settings'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dryRun: isDry, enabled: isEnabled, activeRealLane })
        });
        const data = await res.json();
        if (data.ok) {
          updateDashboard();
        }
      } catch (err) {
        alert('Gagal update mode: ' + err.message);
      }
    }

    async function saveSimpleSettings() {
      const stakeUsd = parseFloat(document.getElementById('cfg-stake-usd').value);
      if (!stakeUsd || stakeUsd <= 0) return alert('Modal stake USD tidak valid');
      const maxVal = document.getElementById('cfg-max-real-buys').value;
      const maxRealBuys = (maxVal === '' || isNaN(parseInt(maxVal, 10))) ? 0 : parseInt(maxVal, 10);

      try {
        const res = await fetch(getApiUrl('/api/settings'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ stakeUsd, maxRealBuys })
        });
        const data = await res.json();
        if (data.ok) {
          const limitMsg = maxRealBuys > 0 ? ('Batas Maks ' + maxRealBuys + 'x Real Buy') : 'Mode Unlimited Real Buy (Tanpa Batas)';
          alert('✅ Pengaturan disimpan: Modal $' + stakeUsd.toFixed(2) + ' USD, ' + limitMsg + '!');
          updateDashboard();
        }
      } catch (err) {
        alert('Gagal menyimpan pengaturan: ' + err.message);
      }
    }

    async function resetRealBuysCounter() {
      if (!confirm('Reset hitungan Real Buy kembali ke 0?')) return;
      try {
        const res = await fetch(getApiUrl('/api/settings'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ realBuysCount: 0 })
        });
        const data = await res.json();
        if (data.ok) {
          alert('✅ Hitungan Real Buy berhasil direset ke 0.');
          updateDashboard();
        }
      } catch (e) {
        alert('Gagal reset: ' + e.message);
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
      const multi = data.multiState || {};
      const lanes = multi.lanes || {};
      liveSolUsd = w.solUsd || 140.0;

      // 0. Live SOL Price Pill
      const solPill = document.getElementById('sol-price-pill');
      if (solPill) {
        solPill.innerText = '⚡ SOL/USD: $' + liveSolUsd.toFixed(2);
      }

      // 1. Autobuy Status Pill & Radio Cards
      const pill = document.getElementById('ab-status-pill');
      const cDry = document.getElementById('card-dryrun');
      const cRealL1 = document.getElementById('card-real-l1');
      const cRealL2 = document.getElementById('card-real-l2');
      const cRealL3 = document.getElementById('card-real-l3');
      const cRealL4 = document.getElementById('card-real-l4');
      const cRealL5 = document.getElementById('card-real-l5');
      const cOff = document.getElementById('card-off');

      cDry.classList.remove('active');
      cRealL1.classList.remove('active');
      if (cRealL2) cRealL2.classList.remove('active');
      cRealL3.classList.remove('active');
      if (cRealL4) cRealL4.classList.remove('active');
      if (cRealL5) cRealL5.classList.remove('active');
      cOff.classList.remove('active');

      if (!s.enabled) {
        pill.className = 'status-pill status-off';
        pill.innerText = 'STATUS: OFF (NON-AKTIF)';
        cOff.classList.add('active');
      } else if (s.dryRun) {
        pill.className = 'status-pill status-dryrun';
        pill.innerText = 'STATUS: DRY_RUN (SEMUA LANE PARALEL)';
        cDry.classList.add('active');
      } else {
        pill.className = 'status-pill status-real';
        pill.innerText = 'STATUS: REAL ON-CHAIN (' + (s.activeRealLane || 'LANE 1').toUpperCase() + ')';
        if (s.activeRealLane === 'lane2' && cRealL2) cRealL2.classList.add('active');
        else if (s.activeRealLane === 'lane3') cRealL3.classList.add('active');
        else if (s.activeRealLane === 'lane4' && cRealL4) cRealL4.classList.add('active');
        else if (s.activeRealLane === 'lane5' && cRealL5) cRealL5.classList.add('active');
        else cRealL1.classList.add('active');
      }

      // 1.1 Inisialisasi Nilai Stake USD & Batas Maks Real Buy
      if (!window._formInitialized && s) {
        const stakeVal = Number(s.stakeUsd) || 1.0;
        document.getElementById('cfg-stake-usd').value = stakeVal.toFixed(2);
        syncSolEquivalent(stakeVal);
        const maxBuys = s.maxRealBuys !== undefined ? s.maxRealBuys : 0;
        const elMax = document.getElementById('cfg-max-real-buys');
        if (elMax) elMax.value = maxBuys;
        window._formInitialized = true;
      }

      if (s) {
        const executed = s.realBuysCount || 0;
        const maxBuys = s.maxRealBuys !== undefined ? s.maxRealBuys : 0;
        const elCounter = document.getElementById('disp-real-buys-counter');
        if (elCounter) {
          if (maxBuys > 0) {
            elCounter.innerText = '(' + executed + ' / ' + maxBuys + ' Dieksekusi)';
            if (executed >= maxBuys) {
              elCounter.style.color = '#f43f5e';
              elCounter.innerText += ' [KUOTA PENUH]';
            } else {
              elCounter.style.color = '#38bdf8';
            }
          } else {
            elCounter.innerText = '(' + executed + ' Dieksekusi · Unlimited ∞)';
            elCounter.style.color = '#38bdf8';
          }
        }
      }

      // 2. Wallet Strip with USD as primary
      if (w.wallet) {
        document.getElementById('wb-address').innerText = w.wallet.slice(0, 4) + '...' + w.wallet.slice(-4);
        document.getElementById('wb-address').title = w.wallet;
      } else {
        document.getElementById('wb-address').innerText = 'Mencari sesi...';
      }

      if (w.balanceSol !== null && w.balanceSol !== undefined) {
        const balUsd = (w.balanceSol * liveSolUsd).toFixed(2);
        document.getElementById('wb-balance').innerText = '$' + balUsd + ' USD (' + w.balanceSol.toFixed(4) + ' SOL)';
      } else {
        document.getElementById('wb-balance').innerText = '$0.00 USD (- SOL)';
      }

      const rentSol = w.reclaimableRentSol || 0;
      const rentUsd = (rentSol * liveSolUsd).toFixed(2);
      document.getElementById('wb-rent').innerText = '$' + rentUsd + ' USD (' + rentSol.toFixed(4) + ' SOL)';

      // 3. History Filter (dihitung dulu agar Lane Card selalu 100% sinkron dengan trades.jsonl yang terverifikasi)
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
      const timeFilteredTrades = cutoff === Infinity 
        ? allTrades 
        : allTrades.filter(t => (now - t.entryTime) <= cutoff);

      // 4. Hitung Simulasi Compound Bankroll ($20/lane) lalu Render Setiap Lane (Lane 1..5)
      const laneSimMap = {
        lane1: simulatePrice2Compound(timeFilteredTrades.filter(t => t.laneId === 'lane1'), s, liveSolUsd),
        lane2: simulatePrice2Compound(timeFilteredTrades.filter(t => t.laneId === 'lane2'), s, liveSolUsd),
        lane3: simulatePrice2Compound(timeFilteredTrades.filter(t => t.laneId === 'lane3'), s, liveSolUsd),
        lane4: simulatePrice2Compound(timeFilteredTrades.filter(t => t.laneId === 'lane4'), s, liveSolUsd),
        lane5: simulatePrice2Compound(timeFilteredTrades.filter(t => t.laneId === 'lane5'), s, liveSolUsd),
      };
      renderLaneCard('lane1', lanes.lane1, timeFilteredTrades.filter(t => t.laneId === 'lane1'), s, 'l1', 'SCALPER +35%', laneSimMap.lane1);
      renderLaneCard('lane2', lanes.lane2, timeFilteredTrades.filter(t => t.laneId === 'lane2'), s, 'l2', 'TRAILING RUNNER', laneSimMap.lane2);
      renderLaneCard('lane3', lanes.lane3, timeFilteredTrades.filter(t => t.laneId === 'lane3'), s, 'l3', 'ZERO-LAG GUARD', laneSimMap.lane3);
      renderLaneCard('lane4', lanes.lane4, timeFilteredTrades.filter(t => t.laneId === 'lane4'), s, 'l4', 'A/B NO-DEV-STALE', laneSimMap.lane4);
      const pol = data.adaptivePolicy || multi.adaptivePolicy || null;
      renderLaneCard('lane5', lanes.lane5, timeFilteredTrades.filter(t => t.laneId === 'lane5'), s, 'l5', pol?.regime || 'AI_ADAPTIVE', laneSimMap.lane5);

      // Render Panel AI Adaptive Policy di Lane 5
      if (pol) {
        const regEl = document.getElementById('l5-regime-badge');
        if (regEl) {
          regEl.innerText = (pol.pauseEntries ? '⏸️ ' : '🧠 ') + (pol.regime || 'AI_ADAPTIVE');
          regEl.style.color = pol.pauseEntries ? '#fbbf24' : '#38bdf8';
        }
        const revEl = document.getElementById('l5-review-time');
        if (revEl) revEl.innerText = 'Update: ' + (pol.updatedAtWib || '-') + ' · Next 15m: ' + (pol.nextReviewWib || '-');
        const sumEl = document.getElementById('l5-plan-summary');
        if (sumEl) sumEl.innerText = '📋 Plan: ' + (pol.planSummary || '-');
        const rsnEl = document.getElementById('l5-plan-reason');
        if (rsnEl) rsnEl.innerText = 'Analisa AI: ' + (pol.reason || '-');
        const subEl = document.getElementById('l5-param-sub');
        if (subEl) {
          const trailTxt = pol.trailingTriggerPercent ? (' · Trail +' + pol.trailingTriggerPercent + '%/-' + pol.trailingDistancePercent + '%') : ' · No-Trail';
          subEl.innerText = 'TP +' + (pol.tpPercent || 22) + '%' + trailTxt + ' · Cap ' + (pol.maxPoolAgeSeconds || 34) + 's · Gate ' + (pol.wsGateMaxPoolAgeSeconds || 35) + 's' + (data.adaptiveGuards?.config?.enabled ? ' · Pengaman simbol pertama 90s / setelah rugpull 60s' : '');
        }
      }

      // Hitung counter per lane berdasarkan jendela waktu yang aktif
      const countAll = timeFilteredTrades.length;
      const countL1 = timeFilteredTrades.filter(t => t.laneId === 'lane1').length;
      const countL2 = timeFilteredTrades.filter(t => t.laneId === 'lane2').length;
      const countL3 = timeFilteredTrades.filter(t => t.laneId === 'lane3').length;
      const countL4 = timeFilteredTrades.filter(t => t.laneId === 'lane4').length;
      const countL5 = timeFilteredTrades.filter(t => t.laneId === 'lane5').length;

      const elCountAll = document.getElementById('count-lane-all');
      if (elCountAll) elCountAll.innerText = countAll;
      const elCount1 = document.getElementById('count-lane-lane1');
      if (elCount1) elCount1.innerText = countL1;
      const elCount2 = document.getElementById('count-lane-lane2');
      if (elCount2) elCount2.innerText = countL2;
      const elCount3 = document.getElementById('count-lane-lane3');
      if (elCount3) elCount3.innerText = countL3;
      const elCount4 = document.getElementById('count-lane-lane4');
      if (elCount4) elCount4.innerText = countL4;
      const elCount5 = document.getElementById('count-lane-lane5');
      if (elCount5) elCount5.innerText = countL5;

      // Filter berdasarkan Lane yang dipilih
      const filteredTrades = activeLaneFilter === 'all'
        ? timeFilteredTrades
        : timeFilteredTrades.filter(t => t.laneId === activeLaneFilter);

      document.getElementById('history-counter').innerText = filteredTrades.length + ' trade';
      const thSim = document.getElementById('th-sim-price2');
      if (thSim) thSim.innerText = 'Compound $' + simBankrollUsd.toFixed(0) + ' · ' + simCompoundPct + '% (Price 2)';
      const bInp = document.getElementById('sim-bankroll-input');
      if (bInp && document.activeElement !== bInp) bInp.value = String(simBankrollUsd);
      const cInp = document.getElementById('sim-compound-pct-input');
      if (cInp && document.activeElement !== cInp) cInp.value = String(simCompoundPct);
      const mInp = document.getElementById('sim-min-bet-input');
      if (mInp && document.activeElement !== mInp) mInp.value = String(simMinOrderUsd);
      const rChk = document.getElementById('sim-rent-guard-chk');
      if (rChk) rChk.checked = simRentGuard;

      const tbody = document.getElementById('history-tbody');
      const expandedPolicies = new Set(Array.from(tbody.querySelectorAll('details[data-policy-key][open]')).map(el => el.dataset.policyKey));
      if (filteredTrades.length > 0) {
        tbody.innerHTML = filteredTrades.map(t => {
          const pnlPct = Number(t.pnlPercent || 0);
          const sign = pnlPct > 0 ? '+' : '';
          const pColor = pnlPct > 0 ? '#10b981' : (pnlPct < 0 ? '#f43f5e' : '#94a3b8');
          const dObj = new Date(t.entryTime);
          const tWib = dObj.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: '2-digit' }) + ' ' + dObj.toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false });
          const tStakeUsd = Number(t.stakeUsd || 5.0);
          const tPnlUsdNum = Number(t.pnlUsd !== undefined ? t.pnlUsd : ((t.pnlSol || 0) * liveSolUsd));
          const isRugTradeFee = pnlPct <= -99 || Number(t.exitPriceUsd || 0) === 0 || (t.exitReason && (t.exitReason.includes('RUG') || t.exitReason === 'DEV_EARLY_REMOVE'));
          const cfgPri = Number(s.priorityFeeSol ?? 0.0001);
          const cfgTip = Number(s.tipFeeSol ?? 0.0001);
          const txCount = isRugTradeFee ? 1 : 2;
          const gasFeeUsd = txCount * (cfgPri + cfgTip + 0.000025) * liveSolUsd;
          const swapFeeUsd = tStakeUsd * (isRugTradeFee ? 0.01 : 0.02);
          const totalFeeUsd = gasFeeUsd + swapFeeUsd;
          const netPnlUsdNum = tPnlUsdNum - totalFeeUsd;
          const netPnlPctNum = tStakeUsd > 0 ? (netPnlUsdNum / tStakeUsd) * 100 : 0;
          const netSign = netPnlUsdNum > 0 ? '+' : '';
          const netColor = netPnlUsdNum > 0 ? '#10b981' : (netPnlUsdNum < 0 ? '#f43f5e' : '#94a3b8');

          // Price 2 Compound Bankroll ($20/lane kronologis)
          const simLane = laneSimMap[t.laneId];
          const simEntry = simLane ? simLane.byTrade.get(t) : null;
          let simCellHtml = '<span style="color:#64748b;">-</span>';
          if (simEntry) {
            if (simEntry.status === 'BUSTED_SKIP') {
              simCellHtml = '<span style="color:#f43f5e; font-weight:700;">🛑 SALDO HABIS</span><br><span style="font-size:9.5px; color:#94a3b8; font-weight:400;">Sisa $' + simEntry.balBefore.toFixed(2) + ' &lt; min TX</span>';
            } else {
              const simSign = simEntry.netUsd > 0 ? '+' : '';
              const simColor = simEntry.netUsd > 0 ? '#10b981' : (simEntry.netUsd < 0 ? '#f43f5e' : '#94a3b8');
              simCellHtml =
                '<span style="color:' + simColor + '; font-weight:700;">' + simSign + '$' + simEntry.netUsd.toFixed(2) + ' <span style="font-size:10px; opacity:0.85;">(' + simSign + simEntry.netPct.toFixed(1) + '%)</span></span>' +
                '<br><span style="font-size:9.5px; color:#94a3b8; font-weight:400;">Bet $' + simEntry.betUsd.toFixed(2) + ' · Saldo $' + simEntry.balAfter.toFixed(2) + ' · fee -$' + simEntry.feeUsd.toFixed(3) + '</span>';
            }
          }

          const tPnlUsd = tPnlUsdNum.toFixed(2);
          const realBadge = t.isRealTrade ? ' <span class="tag-pill" style="background:rgba(16,185,129,0.2); color:#34d399; border:1px solid #10b981; font-size:9px; padding:1px 5px;">⚡ REAL</span>' : '';
          
          let lTag = '<span class="tag-pill" style="background:#1e293b; color:#818cf8; border:1px solid #334155;">⚡ Lane 1</span>';
          if (t.laneId === 'lane2') {
            lTag = '<span class="tag-pill" style="background:#0f172a; color:#06b6d4; border:1px solid #0891b2;">🚀 Lane 2</span>';
          } else if (t.laneId === 'lane3') {
            lTag = '<span class="tag-pill" style="background:#0f172a; color:#10b981; border:1px solid #059669;">🛡️ Lane 3</span>';
          } else if (t.laneId === 'lane4') {
            lTag = '<span class="tag-pill" style="background:#2e1065; color:#d8b4fe; border:1px solid #9333ea;">🧪 Lane 4</span>';
          } else if (t.laneId === 'lane5') {
            lTag = '<span class="tag-pill" style="background:#0c4a6e; color:#38bdf8; border:1px solid #0284c7;">🧠 Lane 5</span>';
          }

          const isRugTrade = pnlPct <= -99 || Number(t.exitPriceUsd || 0) === 0 || (t.exitReason && (t.exitReason.includes('RUG') || t.exitReason === 'DEV_EARLY_REMOVE'));
          let rClass = 'tag-pill';
          if (isRugTrade || t.exitReason === 'ZERO_LAG_DEV_DUMP') rClass += ' reason-rug';
          else if (t.exitReason === 'TAKE_PROFIT') rClass += ' reason-tp';
          else if (t.exitReason && t.exitReason.includes('TIMEOUT')) rClass += ' reason-to';
          else if (t.exitReason === 'STOP_LOSS') rClass += ' reason-sl';
          const reasonLabel = isRugTrade ? ('🚨 RUGPULL (' + (t.exitReason || '-100%') + ')') : (t.exitReason || '-');

          const entryBadge = t.entryClassification 
            ? '<br><span style="font-size:9px; padding:1px 5px; border-radius:3px; font-weight:600; ' + 
                (t.entryClassification.includes('INSTANT') 
                  ? 'background:#064e3b; color:#34d399; border:1px solid #059669;' 
                  : 'background:#3b0764; color:#c084fc; border:1px solid #7e22ce;') + 
              '">' + t.entryClassification + '</span>' 
            : '';

          const tName = t.tokenName || t.name || '';
          const tSym = (t.symbol && t.symbol !== 'SYNDICATE') ? t.symbol : '';
          
          let displayName = tSym || tName || 'Token';
          if (tName && tSym && tName.toUpperCase() !== tSym.toUpperCase()) {
            displayName = tName + ' (' + tSym + ')';
          } else if (tName) {
            displayName = tName;
          }

          const gmgnTokenUrl = 'https://gmgn.ai/sol/token/' + t.mint;
          const tokenDisplay = 
            '<div>' +
              '<a href="' + gmgnTokenUrl + '" target="_blank" rel="noopener" style="color: #38bdf8; text-decoration: none; font-weight: 700; font-size: 0.85rem;" title="Buka chart token di GMGN">' +
                escapeHtml(displayName) + ' <span style="font-size:11px;">↗</span>' +
              '</a>' +
              '<br>' +
              '<a href="' + gmgnTokenUrl + '" target="_blank" rel="noopener" class="mono" style="font-size: 10px; color: #94a3b8; text-decoration: underline;" title="' + t.mint + '">' +
                (t.mint ? t.mint.slice(0, 6) + '...' + t.mint.slice(-4) : '') +
              '</a>' +
              entryBadge +
            '</div>';

          return '<tr>' +
            '<td>' + lTag + realBadge + '</td>' +
            '<td>' + tokenDisplay + '</td>' +
            '<td class="mono" style="white-space:nowrap; font-size:11px;">Masuk: ' + tWib + '<br>Keluar: ' + formatTradeTime(t.exitTime) + '</td>' +
            '<td class="mono">' + (t.elapsedSeconds || 0) + 's</td>' +
            '<td class="mono" style="font-size:11px;">$' + (t.entryPriceUsd||0).toFixed(6) + ' &rarr; $' + (t.exitPriceUsd||0).toFixed(6) + '</td>' +
            '<td class="mono">$' + tStakeUsd.toFixed(2) + '</td>' +
            '<td class="mono" style="color:' + pColor + '; font-weight:700;">' + sign + (t.pnlPercent||0).toFixed(1) + '%</td>' +
            '<td class="mono" style="color:' + pColor + '; font-weight:700;">' + sign + '$' + tPnlUsd + '</td>' +
            '<td class="mono" style="color:' + netColor + '; font-weight:700;">' + netSign + '$' + netPnlUsdNum.toFixed(2) + ' <span style="font-size:10px; opacity:0.85;">(' + netSign + netPnlPctNum.toFixed(1) + '%)</span><br><span style="font-size:9.5px; color:#64748b; font-weight:400;">fee -$' + totalFeeUsd.toFixed(3) + '</span></td>' +
            '<td class="mono">' + simCellHtml + '</td>' +
            '<td><span class="' + rClass + '">' + reasonLabel + '</span></td>' +
            '<td>' + renderTradePolicyAudit(t) + '</td>' +
          '</tr>';
        }).join('');
        tbody.querySelectorAll('details[data-policy-key]').forEach(el => { el.open = expandedPolicies.has(el.dataset.policyKey); });
      } else {
        tbody.innerHTML = '<tr><td colspan="12" style="text-align: center; color: #64748b; padding: 30px;">Tidak ada riwayat transaksi pada jendela waktu ini.</td></tr>';
      }

      // 5. Console Stream
      const cBox = document.getElementById('console-stream');
      const logs = data.recentLogs || [];
      if (logs.length > 0) {
        cBox.innerHTML = logs.map(l => '<div class="log-line">' + escapeHtml(l) + '</div>').join('');
        cBox.scrollTop = cBox.scrollHeight;
      }
    }

    function formatTradeTime(time) {
      if (!Number.isFinite(Number(time)) || Number(time) <= 0) return '-';
      return new Date(Number(time)).toLocaleString('id-ID', {
        timeZone: 'Asia/Jakarta', day: '2-digit', month: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
      });
    }

    function renderTradePolicyAudit(trade) {
      if (trade.laneId !== 'lane5') return '<span style="color:#64748b;">—</span>';
      const audit = trade.adaptivePolicyAudit;
      if (!audit) return '<span style="color:#64748b;">Rules belum tersedia</span>';
      const rules = function(policy) {
        if (!policy) return 'Tidak ada catatan rules pada waktu ini';
        const value = function(key, suffix) {
          return policy[key] === undefined || policy[key] === null ? '?' : escapeHtml(String(policy[key])) + suffix;
        };
        const trail = policy.trailingTriggerPercent > 0 && policy.trailingDistancePercent > 0
          ? 'Trail +' + value('trailingTriggerPercent', '%') + ' / ' + value('trailingDistancePercent', '%')
          : (policy.trailingTriggerPercent === undefined ? 'Trail ?' : 'Trailing nonaktif');
        return 'TP +' + value('tpPercent', '%') + ' · ' + trail +
          '<br>Timeout ' + value('hardTimeoutSeconds', 's') + ' · Umur pool ' + value('maxPoolAgeSeconds', 's') +
          '<br>SL ' + value('stopLossPercent', '%') + ' · Gate ' + value('wsGateMaxPoolAgeSeconds', 's');
      };
      const phase = function(label, item, time) {
        const policy = item && item.policy;
        const mode = policy ? ('Mode A ' + (policy.allowModeA === undefined ? '?' : policy.allowModeA ? 'ON' : 'OFF') +
          ' · Mode B ' + (policy.allowModeB === undefined ? '?' : policy.allowModeB ? 'ON' : 'OFF')) : '';
        const source = item && item.source === 'recorded' ? 'Tercatat worker' :
          item && item.source === 'reconstructed' ? 'Perkiraan dari riwayat policy' : 'Tidak tersedia';
        return '<div style="margin-top:9px;"><strong>' + label + ' · ' + formatTradeTime(time) + '</strong>' +
          '<br>' + rules(policy) + '<br><span style="color:#94a3b8;">' + mode + '</span>' +
          '<br><span style="color:#94a3b8;">' + source + '</span></div>';
      };
      const estimated = audit.entry.source !== 'recorded' || audit.exit.source !== 'recorded' ||
        (audit.changes || []).some(item => item.source !== 'recorded');
      const caption = estimated ? 'Perkiraan historis' : 'Snapshot tersimpan';
      const guard = trade.adaptiveGuard;
      const guardLabel = !guard ? 'Trade sebelum pencatatan pengaman' : !guard.enabled ? 'Pengaman tidak aktif pada trade ini' :
        [guard.firstSymbol ? 'Simbol pertama: 90s' : '', guard.postRug ? 'Setelah rugpull: 60s' : ''].filter(Boolean).join(' · ') || 'Tanpa batas tambahan';
      const hold = function(item) {
        const dynamic = item && item.policy && item.policy.hardTimeoutSeconds;
        return dynamic ? Math.min(Number(dynamic), guard && guard.enabled && guard.capSeconds ? guard.capSeconds : Infinity) + 's' : '?';
      };
      const guardHtml = '<div style="margin-top:8px;color:#fbbf24;">' + guardLabel +
        (guard && guard.enabled ? '<br>Hold efektif entry: ' + hold(audit.entry) + ' · Exit: ' + hold(audit.exit) +
          (guard.trigger ? '<br>Pemicu: ' + escapeHtml(String(guard.trigger.symbol || '')) + ' ' + escapeHtml(String(guard.trigger.mint || '')) : '') : '') + '</div>';
      const changes = (audit.changes || []).map(function(item) {
        return phase('Perubahan rules', item, item.policy.capturedAtMs);
      }).join('');
      return '<details class="trade-policy-details" data-policy-key="' + escapeHtml(trade.mint + ':' + trade.entryTime) + '" style="min-width:250px; max-width:380px; font-size:11px; line-height:1.6;">' +
        '<summary style="cursor:pointer; color:#38bdf8;">' + caption + ' · ' + (audit.changes || []).length + ' perubahan' +
        '<div style="color:#cbd5e1;">' + rules(audit.exit.policy) + '</div></summary>' +
        guardHtml + phase('Saat entry', audit.entry, trade.entryTime) + changes +
        phase('Saat exit dipicu', audit.exit, trade.exitTime) +
        (estimated ? '<div style="margin-top:8px; color:#fbbf24;">Trade lama: dicocokkan dengan waktu penyimpanan policy; waktu worker memuatnya dapat berbeda.</div>' : '') +
        '</details>';
    }

    function renderLaneCard(laneId, laneData, laneTrades, settings, prefix, defaultTag, laneSim) {
      const l = laneData || { wins: 0, losses: 0, totalTrades: 0, winRate: 0, realizedPnl: 0, openPosition: null, recentLogs: [] };
      const stakeVal = Number(settings.stakeUsd) || 5.0;
      const tList = Array.isArray(laneTrades) ? laneTrades : [];
      const totalTrades = tList.length;
      const wins = tList.filter(t => Number(t.pnlPercent || 0) > 0 && Number(t.exitPriceUsd || 0) > 0).length;
      const rugs = tList.filter(t => Number(t.pnlPercent || 0) <= -99 || Number(t.exitPriceUsd || 0) === 0 || (t.exitReason && t.exitReason.includes('RUG'))).length;
      const losses = totalTrades - wins;
      const winRate = totalTrades > 0 ? Math.round((wins / totalTrades) * 100) : 0;
      const realizedPnl = tList.reduce((acc, t) => acc + (t.pnlUsd !== undefined ? Number(t.pnlUsd) : ((Number(t.pnlPercent || 0) / 100) * Number(t.stakeUsd || 1))), 0);

      // Status Pill
      const pill = document.getElementById(prefix + '-mode-pill');
      if (pill) {
        if (!settings.enabled) {
          pill.className = 'status-pill status-off';
          pill.innerText = 'OFF';
        } else if (!settings.dryRun && settings.activeRealLane === laneId) {
          pill.className = 'status-pill status-real';
          pill.innerText = '⚡ REAL ON-CHAIN ⭐';
        } else {
          pill.className = 'status-pill status-dryrun';
          pill.innerText = '🧪 ' + defaultTag;
        }
      }

      // Stats (disinkronkan langsung dari trades.jsonl agar rugpull tidak pernah dianggap profit)
      document.getElementById(prefix + '-stake').innerText = '$' + stakeVal.toFixed(2);
      document.getElementById(prefix + '-winrate').innerText = winRate + '%';
      document.getElementById(prefix + '-trades-count').innerText = totalTrades + ' Trade (' + wins + 'W/' + losses + 'L' + (rugs > 0 ? ' · ' + rugs + ' RUG' : '') + ')';
      
      const pnlSign = realizedPnl >= 0 ? '+' : '';
      const pnlEl = document.getElementById(prefix + '-pnl');
      pnlEl.innerText = pnlSign + '$' + realizedPnl.toFixed(2);
      pnlEl.className = 'mini-val mono ' + (realizedPnl >= 0 ? 'val-emerald' : 'val-rose');
      
      const pnlSolEst = (realizedPnl / liveSolUsd).toFixed(4);
      document.getElementById(prefix + '-pnl-sol').innerText = pnlSign + pnlSolEst + ' SOL';

      // Net PnL After Fee (Priority + Tip + Base Gas + 2% Swap Fee)
      const cfgPri = Number(settings.priorityFeeSol ?? 0.0001);
      const cfgTip = Number(settings.tipFeeSol ?? 0.0001);
      let totalFeeUsd = 0;
      for (const t of tList) {
        const tStake = Number(t.stakeUsd || stakeVal);
        const tPnlPct = Number(t.pnlPercent || 0);
        const isRug = tPnlPct <= -99 || Number(t.exitPriceUsd || 0) === 0 || (t.exitReason && t.exitReason.includes('RUG'));
        const txCnt = isRug ? 1 : 2;
        const gasUsd = txCnt * (cfgPri + cfgTip + 0.000025) * liveSolUsd;
        totalFeeUsd += gasUsd + tStake * (isRug ? 0.01 : 0.02);
      }
      const netRealizedPnl = realizedPnl - totalFeeUsd;
      const netSign = netRealizedPnl >= 0 ? '+' : '';
      const netEl = document.getElementById(prefix + '-net-pnl');
      if (netEl) {
        netEl.innerText = netSign + '$' + netRealizedPnl.toFixed(2);
        netEl.className = 'mini-val mono ' + (netRealizedPnl >= 0 ? 'val-emerald' : 'val-rose');
      }
      const feeEl = document.getElementById(prefix + '-net-fee');
      if (feeEl) {
        feeEl.innerText = 'Fee: -$' + totalFeeUsd.toFixed(2) + ' (' + netSign + (netRealizedPnl / liveSolUsd).toFixed(4) + ' SOL)';
      }

      const sim = laneSim || { initBankroll: simBankrollUsd, compoundPct: simCompoundPct, finalBal: simBankrollUsd, minBal: simBankrollUsd, peakBal: simBankrollUsd, totalFeeUsd: 0, roiPct: 0, tradesExecuted: 0, totalTrades: 0, busted: false };
      const simLblEl = document.getElementById(prefix + '-sim-label');
      if (simLblEl) simLblEl.innerText = 'Compound $' + sim.initBankroll.toFixed(0) + ' (' + sim.compoundPct + '%)';
      const simPnlEl = document.getElementById(prefix + '-sim-pnl');
      if (simPnlEl) {
        const roiSign = sim.roiPct >= 0 ? '+' : '';
        if (sim.busted) {
          simPnlEl.innerText = '🛑 $' + sim.finalBal.toFixed(2) + ' (STOP #' + sim.bustedAtIdx + ')';
          simPnlEl.className = 'mini-val mono val-rose';
        } else {
          simPnlEl.innerText = '$' + sim.finalBal.toFixed(2) + ' (' + roiSign + sim.roiPct.toFixed(1) + '%)';
          simPnlEl.className = 'mini-val mono ' + (sim.finalBal >= sim.initBankroll ? 'val-emerald' : 'val-rose');
        }
      }
      const simSubEl = document.getElementById(prefix + '-sim-sub');
      if (simSubEl) {
        simSubEl.innerText = sim.busted
          ? ('Habis @' + (sim.bustedSymbol || '-') + ' (' + (sim.bustedAtTimeWib || '-') + ') · Fee -$' + sim.totalFeeUsd.toFixed(2))
          : ('Min $' + sim.minBal.toFixed(2) + ' · Peak $' + sim.peakBal.toFixed(2) + ' · Fee -$' + sim.totalFeeUsd.toFixed(2));
      }

      // Open Position (gunakan harga & PnL LIVE saat ini, bukan peak)
      const pos = l.openPosition;
      const openCont = document.getElementById(prefix + '-open-container');
      const openCount = document.getElementById(prefix + '-open-count');

      if (pos) {
        openCount.innerText = '1';
        const curPrice = pos.currentPriceUsd || pos.entryPriceUsd || 0;
        const curPnl = pos.currentPnlPercent !== undefined
          ? Number(pos.currentPnlPercent)
          : (pos.entryPriceUsd > 0 ? ((curPrice - pos.entryPriceUsd) / pos.entryPriceUsd) * 100 : 0);
        const peakPnl = Number(pos.peakPnlPercent || 0);
        const sign = curPnl >= 0 ? '+' : '';
        const elapsedSec = Math.floor((Date.now() - pos.entryTime) / 1000);
        const adaptiveTimeout = (window._lastData?.adaptivePolicy?.hardTimeoutSeconds) || 22;
        const maxSec = laneId === 'lane2' ? 60 : (laneId === 'lane3' ? 18 : (laneId === 'lane5' ? adaptiveTimeout : 45));
        const pct = Math.min(100, Math.round((elapsedSec / maxSec) * 100));
        const pnlUsdEst = ((curPnl / 100) * pos.stakeUsd).toFixed(2);

        openCont.innerHTML = '<table class="pos-table">' +
          '<thead><tr><th>Token</th><th>Entry ($)</th><th>Price Live</th><th>PnL Live</th></tr></thead>' +
          '<tbody><tr>' +
            '<td><strong>' + pos.symbol + '</strong><br><span style="font-size:10px; color:#94a3b8;">' + (pos.mint ? pos.mint.slice(0, 6) + '...' : '') + '</span></td>' +
            '<td class="mono">$' + (pos.entryPriceUsd||0).toFixed(6) + '</td>' +
            '<td class="mono">$' + curPrice.toFixed(6) + '<br><span style="font-size:10px; color:#94a3b8;">Peak +' + peakPnl.toFixed(1) + '%</span></td>' +
            '<td class="mono ' + (curPnl >= 0 ? 'val-emerald' : 'val-rose') + '" style="font-weight:700;">' + sign + curPnl.toFixed(1) + '%<br><span style="font-size:10px;">(' + sign + '$' + pnlUsdEst + ')</span></td>' +
          '</tr></tbody>' +
        '</table>' +
        '<div style="margin-top:6px; font-size:11px; display:flex; justify-content:space-between;">' +
          '<span>⏱️ Timer: ' + elapsedSec + 's / ' + maxSec + 's</span>' +
          '<span style="color:var(--amber);">Exit Detik ' + maxSec + '</span>' +
        '</div>' +
        '<div class="countdown-bar-wrap"><div class="countdown-bar-fill" style="width:' + pct + '%;"></div></div>';
      } else {
        openCount.innerText = '0';
        openCont.innerHTML = '<div class="empty-hint">Tidak ada posisi terbuka (Kas bebas)</div>';
      }

      // Recent Logs
      const logs = l.recentLogs || [];
      const logsEl = document.getElementById(prefix + '-recent-logs');
      if (logs.length > 0) {
        const last3 = logs.slice(-3);
        logsEl.innerHTML = last3.map(l => '<div style="color:#cbd5e1; padding:2px 0;">' + escapeHtml(l) + '</div>').join('');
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
