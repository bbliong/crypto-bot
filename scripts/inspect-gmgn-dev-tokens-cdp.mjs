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
  const devWallets = [
    { dev: 'DbVza4wbvFZ1WGm44yMLtQnL8ry9cQfSUZaL9BnRuzLX', name: 'Dev Pepetide / Trademark / BTC' },
    { dev: '7NugrjJsQB8tAdRbfgJAtowuN3dNT4KGzpe1ZbNvvhom', name: 'Dev RING / MEOW' },
  ];

  for (const { dev, name } of devWallets) {
    console.log(`\n======================================================`);
    console.log(`Fetching Dev Created Tokens for: ${name} (${dev})`);
    console.log(`======================================================`);
    
    const expr = `(async () => {
      try {
        const res = await fetch('/api/v1/dev_created_tokens/sol/${dev}');
        const json = await res.json();
        return json.data?.tokens || [];
      } catch (e) {
        return { error: e.message };
      }
    })()`;

    try {
      const tokens = await cdpEval(expr);
      console.log(`Returned tokens count: ${tokens.length}`);
      if (Array.isArray(tokens)) {
        for (const t of tokens) {
          console.log(`\n🪙 Token: ${t.symbol} [${t.token_address?.slice(0, 8)}...]`);
          console.log(`   Created: ${new Date(t.created_at * 1000).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}`);
          console.log(`   MCap: $${(t.market_cap || 0).toLocaleString()} | Liq: $${(t.pool_liquidity || 0).toLocaleString()}`);
          
          // Print all fields related to bundler, rat, snipers
          const metrics = {};
          for (const [k, v] of Object.entries(t)) {
            if (['bundler', 'bundle', 'rat', 'sniper', 'top', 'hold', 'rug', 'status', 'progress'].some(x => k.toLowerCase().includes(x))) {
              metrics[k] = v;
            }
          }
          console.log(`   Metrics:`, metrics);
        }
      } else {
        console.log(tokens);
      }
    } catch (err) {
      console.error('Error:', err.message);
    }
  }
}

main().catch(console.error);
