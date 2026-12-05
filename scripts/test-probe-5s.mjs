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

async function probeTokenStatSample(mint) {
  const expr = `(async () => {
    try {
      const r = await fetch('/api/v1/token_stat/sol/${mint}');
      const j = await r.json();
      return j?.data;
    } catch (e) {
      return { error: e.message };
    }
  })()`;
  return await cdpEval(expr);
}

async function test5sProbe() {
  const mint = 'AkSM8h6z1PVMTDhZfaBcAzAWNNtJ1mnbjnfK4HRGcPVA'; // VIBE Gen 1
  console.log(`Probing token_stat for ${mint.slice(0, 8)}...`);
  
  for (let i = 1; i <= 3; i++) {
    const data = await probeTokenStatSample(mint);
    console.log(`Probe #${i} (${new Date().toLocaleTimeString('id-ID')} WIB):`, {
      bundler_pct: data?.top_bundler_trader_percentage,
      holders: data?.holder_count,
      sniper_hold: data?.top70_sniper_hold_rate,
      creator_hold: data?.creator_hold_rate,
      fresh_wallets: data?.fresh_wallet_rate
    });
    if (i < 3) await new Promise(r => setTimeout(r, 5000));
  }
}

test5sProbe().catch(console.error);
