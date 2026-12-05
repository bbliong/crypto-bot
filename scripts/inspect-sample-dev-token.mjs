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
  const expr = `(async () => {
    const dev = '7NugrjJsQB8tAdRbfgJAtowuN3dNT4KGzpe1ZbNvvhom';
    const res = await fetch('/api/v1/dev_created_tokens/sol/' + dev);
    const json = await res.json();
    return json.data?.tokens[0]; // Take sample
  })()`;

  const sample = await cdpEval(expr);
  console.log('Complete Dev Created Token Object:');
  console.log(JSON.stringify(sample, null, 2));
}

main().catch(console.error);
