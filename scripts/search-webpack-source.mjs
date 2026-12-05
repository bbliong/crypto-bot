import WebSocket from 'ws';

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
  const expr = `(() => {
    let req;
    window.webpackChunk_N_E.push([['probe_' + Date.now()], {}, (r) => { req = r; }]);
    if (!req) return { error: 'No webpack require' };

    const moduleIds = Object.keys(req.m);
    const results = [];
    const keywords = ['token_security', 'token_dev_info', 'token_trader_stat', 'smartmoney_wallet_activity', 'bluechip_owner', 'rat_trader', 'rug_pull', 'is_honeypot', 'smart_degen'];

    for (const id of moduleIds) {
      try {
        const src = req.m[id].toString();
        const hits = [];
        for (const kw of keywords) {
          if (src.includes(kw)) hits.push(kw);
        }
        if (hits.length >= 2) {
          // Extract snippets around keywords
          const snippets = [];
          for (const h of hits) {
            const idx = src.indexOf(h);
            const start = Math.max(0, idx - 100);
            const end = Math.min(src.length, idx + 200);
            snippets.push({ keyword: h, snippet: src.slice(start, end).replace(/\\s+/g, ' ') });
          }
          results.push({ id, hits, snippets: snippets.slice(0, 3) });
          if (results.length >= 20) break;
        }
      } catch (e) {}
    }

    return { total: moduleIds.length, matched: results.length, results };
  })()`;

  const res = await cdpEval(expr);
  console.log('Total modules:', res.total);
  console.log('Matched modules:', res.matched);
  for (const r of res.results) {
    console.log(`\n======================================================`);
    console.log(`📦 Module ID: ${r.id} | Hits: ${r.hits.join(', ')}`);
    for (const sn of r.snippets) {
      console.log(`   [${sn.keyword}]: ...${sn.snippet}...`);
    }
  }
}

main().catch(console.error);
