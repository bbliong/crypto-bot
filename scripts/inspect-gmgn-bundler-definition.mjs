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
    { name: 'VIBE Gen 1', mint: 'AkSM8h6zQJg1rZ7r6d91R6W9a9L1F2k8y9Zniev6djew' },
    { name: 'RING Gen 4', mint: 'FSkVC8NXpMeA47pjewohWF6TC4CaqiWpBQKWHuW7aqUE' },
    { name: 'MEOW (Winner)', mint: 'CnvGLjxhw8Z7Qj2fj4uvHtcSL7uJdkfRdhG55L1qZjKs' },
    { name: 'Pepetide', mint: 'CsvsmGM3usM4W7sD9UEa5MEcrAs7yZ9YgsHAHKoNczeg' }
  ];

  for (const { name, mint } of mints) {
    const expr = `(async () => {
      try {
        const [secRes, tokenRes] = await Promise.all([
          fetch('/api/v1/token_security_sol/' + '${mint}').then(r => r.json()),
          fetch('/defi/quotation/v1/tokens/sol/' + '${mint}').then(r => r.json())
        ]);
        return {
          security: secRes?.data || {},
          token: tokenRes?.data?.token || {}
        };
      } catch (e) {
        return { error: e.message };
      }
    })()`;

    try {
      const res = await cdpEval(expr);
      console.log(`\n======================================================`);
      console.log(`🪙 ${name} (${mint.slice(0, 8)}...)`);
      
      const sec = res.security;
      const tok = res.token;
      
      const bundlerKeys = {};
      for (const [k, v] of Object.entries({ ...sec, ...tok })) {
        if (k.toLowerCase().includes('bundle') || k.toLowerCase().includes('sniper') || k.toLowerCase().includes('dev')) {
          bundlerKeys[k] = v;
        }
      }
      console.log('Bundler & Launch Metrics:', bundlerKeys);
    } catch (e) {
      console.error(e);
    }
  }
}

main().catch(console.error);
