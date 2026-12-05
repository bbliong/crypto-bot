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

async function testLatency() {
  const mint = 'Goh4ZhFavJoGEr2reYTUowARLdbLyLBjX63mbiZHRcSv';
  const expr = `(async () => {
    const t0 = performance.now();
    try {
      const res = await fetch('/api/v1/token_stat/sol/' + '${mint}');
      const json = await res.json();
      const latency = performance.now() - t0;
      return {
        latencyMs: latency.toFixed(0),
        bundler_pct: json.data?.top_bundler_trader_percentage,
        holder_count: json.data?.holder_count
      };
    } catch (e) {
      return { error: e.message };
    }
  })()`;

  const res = await cdpEval(expr);
  console.log('Hasil Test Latency API GMGN Token Stat:');
  console.log(res);
}

testLatency().catch(console.error);
