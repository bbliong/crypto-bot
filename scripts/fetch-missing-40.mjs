import WebSocket from 'ws';
import fs from 'fs';

async function cdpEval(expr) {
  const tabsRes = await fetch('http://127.0.0.1:9223/json');
  const tabs = await tabsRes.json();
  const pageTab = tabs.find(t => t.type === 'page' && t.url.includes('gmgn.ai'));
  if (!pageTab) throw new Error('No GMGN tab found');

  return new Promise((resolve, reject) => {
    const ws = new WebSocket(pageTab.webSocketDebuggerUrl);
    ws.on('open', () => {
      ws.send(JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: {
          expression: expr,
          awaitPromise: true,
          returnByValue: true
        }
      }));
    });
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.id === 1) {
        ws.close();
        if (msg.result?.exceptionDetails) {
          reject(new Error(JSON.stringify(msg.result.exceptionDetails)));
        } else {
          resolve(msg.result?.result?.value);
        }
      }
    });
    ws.on('error', reject);
  });
}

async function main() {
  const CACHE_FILE = 'data/smartmoney-tokens-cdp-cache.json';
  const cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));

  // Get missing
  const events = [];
  const lines = fs.readFileSync('data/smartmoney-native-events.jsonl', 'utf8').split('\n');
  for (const l of lines) {
    if (!l.trim()) continue;
    try { events.append ? events.push(JSON.parse(l)) : events.push(JSON.parse(l)); } catch(e) {}
  }

  const WINDOW_MS = 180 * 1000;
  const buys_by_mint = new Map();
  const sells_by_mint = new Map();
  const cooldown = new Map();
  const missing = [];

  for (const ev of events) {
    const side = ev.side;
    const mint = ev.mint;
    const ts = ev.timestamp;
    const usd = ev.amountUsd;

    if (side === 'sell') {
      const sList = sells_by_mint.get(mint) || [];
      sList.push(ev);
      sells_by_mint.set(mint, sList);
      continue;
    }
    if (usd < 50) continue;
    if ((cooldown.get(mint) || 0) > ts) continue;
    const cutoff = ts - WINDOW_MS;
    let bList = (buys_by_mint.get(mint) || []).filter(b => b.timestamp >= cutoff);
    bList.push(ev);
    buys_by_mint.set(mint, bList);

    const sRecent = (sells_by_mint.get(mint) || []).filter(s => s.timestamp >= cutoff);
    if (sRecent.length > 0) continue;

    const makers = new Set(bList.map(b => b.maker));
    const tot_usd = bList.reduce((acc, b) => acc + b.amountUsd, 0);
    if (makers.size >= 3 && tot_usd >= 500) {
      cooldown.set(mint, ts + 600 * 1000);
      if (!cache[mint] || cache[mint].dev === null) {
        if (!missing.includes(mint)) missing.push(mint);
      }
    }
  }

  console.log(`Fetching ${missing.length} missing mints...`);

  const BATCH_SIZE = 15;
  for (let i = 0; i < missing.length; i += BATCH_SIZE) {
    const batch = missing.slice(i, i + BATCH_SIZE);
    process.stdout.write(`Batch ${Math.floor(i / BATCH_SIZE) + 1}/${Math.ceil(missing.length / BATCH_SIZE)}... `);

    const expr = `(async () => {
      const mints = ${JSON.stringify(batch)};
      const results = {};
      for (const mint of mints) {
        try {
          const rDev = await (await fetch('/api/v1/token_dev_info/sol/' + mint)).json();
          const rTrader = await (await fetch('/vas/api/v1/token_trader_stat/sol/' + mint)).json();
          const rStat = await (await fetch('/api/v1/token_stat/sol/' + mint)).json();
          const rSec = await (await fetch('/api/v1/token_security_sol/sol/' + mint)).json();
          results[mint] = {
            dev: rDev.data || null,
            trader: rTrader.data || null,
            stat: rStat.data || null,
            sec: rSec.data || null
          };
        } catch(e) {
          results[mint] = { error: e.message };
        }
      }
      return results;
    })()`;

    const res = await cdpEval(expr);
    Object.assign(cache, res);
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2), 'utf8');
    console.log('OK');
  }

  console.log(`Updated cache: ${Object.keys(cache).length} tokens total.`);
}

main().catch(console.error);
