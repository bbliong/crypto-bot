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
  const mintFloaty = '481Yk3fKquE6Z6y3mjnfc99wLWPrdnAdmhBWPjEtUPKB';
  const mintVenice = 'GKBQGvRTYVTi6GyvNaRTb1ZZ19JSR1VDQem9pMJwVJNu';
  const mintAnusha = 'GQ6kri4SVTB7JogC6SzMA452t7zRrb8o7SxPK4EurP3x';

  const expr = `(async () => {
    const res = await fetch('/vas/api/v1/token_trader_stat/sol/${mintFloaty}');
    const text = await res.text();
    return { status: res.status, text: text.slice(0, 500) };
  })()`;

  const res = await cdpEval(expr);
  console.log('VAS response:', res);
}

main().catch(console.error);
