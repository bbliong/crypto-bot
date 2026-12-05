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
  const tokens = [
    { label: 'WINNER Floaty (+20%)', mint: '481Yk3fKquE6Z6y3mjnfc99wLWPrdnAdmhBWPjEtUPKB' },
    { label: 'WINNER VVV (+23%)', mint: 'D1ke9BTra4koCttibeG5ovPXA9rGorvmqpuLzPNhrnWG' },
    { label: 'WINNER ANUSHA (+30%)', mint: 'GQ6kri4SVTB7JogC6SzMA452t7zRrb8o7SxPK4EurP3x' },
    { label: 'RUGPULL Venice (-100%)', mint: 'GKBQGvRTYVTi6GyvNaRTb1ZZ19JSR1VDQem9pMJwVJNu' },
    { label: 'RUGPULL URANUS (-100%)', mint: 'C8vF8a5g8aB15aR5B7vQ6a6zJ8Q8F6g8pump' },
    { label: 'RUGPULL SPCXx (-100%)', mint: 'Xs3oZwbHCe9BaJ2fB7vQ6a6zJ8Q8F6g8pump' }
  ];

  const expr = `(async () => {
    const tokens = ${JSON.stringify(tokens)};
    const out = [];
    for (const t of tokens) {
      const item = { label: t.label, mint: t.mint };
      try {
        const r1 = await (await fetch('/vas/api/v1/token_trader_stat/sol/' + t.mint)).json();
        item.trader = r1.data;
      } catch (e) { item.traderErr = e.message; }

      try {
        const r2 = await (await fetch('/api/v1/token_dev_info/sol/' + t.mint)).json();
        item.dev = r2.data;
      } catch (e) { item.devErr = e.message; }

      try {
        const r3 = await (await fetch('/api/v1/token_bundler_stat/sol/' + t.mint)).json();
        item.bundler = r3.data;
      } catch (e) { item.bundlerErr = e.message; }

      try {
        const r4 = await (await fetch('/api/v1/token_stat/sol/' + t.mint)).json();
        item.stat = r4.data;
      } catch (e) { item.statErr = e.message; }

      out.push(item);
    }
    return out;
  })()`;

  const results = await cdpEval(expr);
  for (const r of results) {
    console.log(`\n======================================================`);
    console.log(`🪙 ${r.label} [${r.mint.slice(0, 8)}...]`);
    console.log(`   VAS Trader Stat:`, r.trader);
    console.log(`   Dev Info       :`, r.dev);
    console.log(`   Bundler Stat   :`, r.bundler);
    if (r.stat) {
      console.log(`   Token Stat     : Price: $${r.stat.price} | Holders: ${r.stat.holder_count} | Bluechip: ${r.stat.bluechip_owner_percentage || r.stat.bluechip_owner_count} | Top10: ${r.stat.top_10_holder_rate}`);
    }
  }
}

main().catch(console.error);
