import WebSocket from 'ws';

export async function fetchBundlerRateViaCdp(mint, cdpUrl = 'http://127.0.0.1:9223', timeoutMs = 1500) {
  try {
    const tabsRes = await fetch(`${cdpUrl}/json`);
    if (!tabsRes.ok) return null;
    const tabs = await tabsRes.json();
    const pageTab = tabs.find(t => t.type === 'page' && t.url && t.url.includes('gmgn.ai'));
    if (!pageTab || !pageTab.webSocketDebuggerUrl) return null;

    return await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        resolve(null);
      }, timeoutMs);

      const ws = new WebSocket(pageTab.webSocketDebuggerUrl);
      ws.on('open', () => {
        const expr = `(async () => {
          try {
            const r = await fetch('/api/v1/token_stat/sol/${mint}');
            const j = await r.json();
            return j?.data?.top_bundler_trader_percentage;
          } catch { return null; }
        })()`;
        ws.send(JSON.stringify({
          id: 999,
          method: 'Runtime.evaluate',
          params: { expression: expr, awaitPromise: true, returnByValue: true }
        }));
      });

      ws.on('message', (msg) => {
        try {
          const data = JSON.parse(msg.toString());
          if (data.id === 999) {
            clearTimeout(timer);
            ws.close();
            const val = data.result?.result?.value;
            if (val !== undefined && val !== null) {
              const num = Number(val);
              resolve(!isNaN(num) ? num : null);
              return;
            }
            resolve(null);
          }
        } catch {
          clearTimeout(timer);
          try { ws.close(); } catch {}
          resolve(null);
        }
      });

      ws.on('error', () => {
        clearTimeout(timer);
        resolve(null);
      });
    });
  } catch {
    return null;
  }
}

async function test() {
  console.log('Testing Goh4ZhFa (Runner with ~10% bundler)...');
  const t0 = performance.now();
  const rate1 = await fetchBundlerRateViaCdp('Goh4ZhFavJoGEr2reYTUowARLdbLyLBjX63mbiZHRcSv');
  console.log(`Rate: ${rate1} (${(rate1 * 100).toFixed(2)}%) in ${(performance.now() - t0).toFixed(1)} ms`);

  console.log('Testing 5VPxBPm6 (Rugpull with 0% bundler)...');
  const t1 = performance.now();
  const rate2 = await fetchBundlerRateViaCdp('5VPxBPm6psMeWEXZgAve4o87VdJ9f7ovJuUMsWebjikq');
  console.log(`Rate: ${rate2} (${(rate2 * 100).toFixed(2)}%) in ${(performance.now() - t1).toFixed(1)} ms`);
}

test();
