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
  const allTrades = [];
  const seenTrades = new Set();
  const mintsMap = new Map();

  for (const path of [
    'data/backup-dryrun-before-escalation-reset-1795273538049.json',
    'data/backup-dryrun-before-smartwhale-reset-1795282864304.json',
    'data/dryrun-3scenarios-live.json'
  ]) {
    if (!fs.existsSync(path)) continue;
    const d = JSON.parse(fs.readFileSync(path, 'utf8'));
    for (const k of ['ap_smartmoney_convergence_30', 'ap_smartmoney_convergence_30_g']) {
      for (const t of d[k]?.closedTrades || []) {
        const id = `${t.mint}:${t.openedAt}`;
        if (!seenTrades.has(id)) {
          seenTrades.add(id);
          allTrades.push(t);
          if (!mintsMap.has(t.mint)) {
            mintsMap.set(t.mint, {
              mint: t.mint,
              symbol: t.tokenSymbol || t.symbol || 'UNKNOWN',
              trades: []
            });
          }
          mintsMap.get(t.mint).trades.push(t);
        }
      }
    }
  }

  const uniqueMints = Array.from(mintsMap.values());
  console.log(`Loaded ${allTrades.length} Smart Money trades across ${uniqueMints.length} unique tokens.`);

  const CACHE_FILE = 'data/smartmoney-tokens-cdp-cache.json';
  let cache = {};
  if (fs.existsSync(CACHE_FILE)) {
    try { cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')); } catch (e) {}
  }

  const toFetch = uniqueMints.filter(m => !cache[m.mint]);
  console.log(`Need to fetch ${toFetch.length} tokens via CDP (${Object.keys(cache).length} already in cache)...`);

  const BATCH_SIZE = 15;
  for (let i = 0; i < toFetch.length; i += BATCH_SIZE) {
    const batch = toFetch.slice(i, i + BATCH_SIZE);
    process.stdout.write(`Fetching batch ${Math.floor(i / BATCH_SIZE) + 1}/${Math.ceil(toFetch.length / BATCH_SIZE)} (${batch.length} tokens)... `);
    
    const expr = `(async () => {
      const mints = ${JSON.stringify(batch.map(b => b.mint))};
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

    try {
      const batchRes = await cdpEval(expr);
      Object.assign(cache, batchRes);
      fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2), 'utf8');
      console.log('OK');
    } catch (e) {
      console.log('Error:', e.message);
    }
  }

  console.log(`\nAll ${Object.keys(cache).length} token profiles saved to ${CACHE_FILE}.`);
}

main().catch(console.error);
