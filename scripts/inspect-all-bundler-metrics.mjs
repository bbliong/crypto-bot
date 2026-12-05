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
  const mints = [
    { name: 'VIBE Gen 1 (11:08 WIB)', mint: 'AkSM8h6zQJg1rZ7r6d91R6W9a9L1F2k8y9Zniev6djew' },
    { name: 'VIBE Gen 2 (11:14 WIB)', mint: 'AsSsfuPL11J73Qp54s49Vv9oH8xUeG1eC1wL2b7M8nK9' },
    { name: 'RING Gen 1 (09:50 WIB)', mint: 'CqqW58Cg9YmCAVvPWXHqngqqy9Wx9Zniev6djewFT21U' },
    { name: 'RING Gen 2 (09:54 WIB)', mint: '5VPxBPm6psMeWEXZgAve4o87VdJ9f7ovJuUMsWebjikq' },
    { name: 'RING Gen 4 (10:11 WIB)', mint: 'FSkVC8NXpMeA47pjewohWF6TC4CaqiWpBQKWHuW7aqUE' },
    { name: 'MEOW (CnvGLjxh...)', mint: 'CnvGLjxhw8Z7Qj2fj4uvHtcSL7uJdkfRdhG55L1qZjKs' }
  ];

  console.log('=== PEMERIKSAAN BUNDLER STATS DI GMGN ===');
  for (const { name, mint } of mints) {
    const expr = `(async () => {
      try {
        const res = await fetch('/api/v1/token_stat/sol/' + '${mint}');
        const json = await res.json();
        return json?.data || {};
      } catch (e) {
        return { error: e.message };
      }
    })()`;

    const data = await cdpEval(expr);
    const bundlerPct = (Number(data.top_bundler_trader_percentage || 0) * 100).toFixed(2);
    const devPct = (Number(data.creator_hold_rate || 0) * 100).toFixed(2);
    const top10 = (Number(data.top_10_holder_rate || 0) * 100).toFixed(2);
    const sniperHold = (Number(data.top70_sniper_hold_rate || 0) * 100).toFixed(2);
    console.log(`\n🪙 ${name}:`);
    console.log(`   • Bundler % (top_bundler_trader_percentage) : ${bundlerPct}%`);
    console.log(`   • Dev / Creator Hold Rate                  : ${devPct}%`);
    console.log(`   • Top 10 Holders Rate                      : ${top10}%`);
    console.log(`   • Sniper Hold Rate                         : ${sniperHold}%`);
    console.log(`   • Total Holders                            : ${data.holder_count}`);
  }
}

main().catch(console.error);
