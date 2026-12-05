import WebSocket from 'ws';

async function cdpEval(expr) {
  const tabsRes = await fetch('http://127.0.0.1:9223/json');
  const tabs = await tabsRes.json();
  const pageTab = tabs.find(t => t.type === 'page' && t.url && t.url.includes('gmgn.ai'));
  if (!pageTab || !pageTab.webSocketDebuggerUrl) throw new Error('No GMGN tab found');

  return new Promise((resolve, reject) => {
    const ws = new WebSocket(pageTab.webSocketDebuggerUrl);
    ws.on('open', () => {
      ws.send(JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: { expression: expr, awaitPromise: true, returnByValue: true }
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

async function test1sRateLimit() {
  console.log('=== UJI COBA STRESS TEST GMGN TOKEN_STAT TIAP 1 DETIK ===');
  const mint = '8TeW6Ubb8bZdgReGrLY16Z3E3vdj4KL15yqkWMgrWhPY';
  const total = 10;
  let successes = 0;
  let rateLimits = 0;

  for (let i = 1; i <= total; i++) {
    const t0 = performance.now();
    const expr = `(async () => {
      try {
        const res = await fetch('/api/v1/token_stat/sol/${mint}');
        const json = await res.json().catch(() => null);
        return { status: res.status, ok: res.ok, bundler: json?.data?.top_bundler_trader_percentage };
      } catch (e) {
        return { error: e.message };
      }
    })()`;

    const r = await cdpEval(expr);
    const lat = (performance.now() - t0).toFixed(0);
    if (r.status === 200 && r.bundler !== undefined) {
      successes++;
      console.log(`Req #${String(i).padStart(2)} (t+${i-1}s) | Status: 200 | Latency: ${lat}ms | Bundler: ${(Number(r.bundler)*100).toFixed(2)}% | OK`);
    } else {
      rateLimits++;
      console.log(`Req #${String(i).padStart(2)} | Status: ${r.status}`);
    }
    if (i < total) await new Promise(res => setTimeout(res, 1000));
  }

  console.log(`HASIL TIAP 1 DETIK: Sukses: ${successes}/${total} | RateLimit: ${rateLimits}`);
}

test1sRateLimit().catch(console.error);
