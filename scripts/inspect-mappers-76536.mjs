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
  const expr = `(() => {
    let req;
    window.webpackChunk_N_E.push([['probe_' + Date.now()], {}, (r) => { req = r; }]);
    if (!req) return { error: 'No webpack require' };

    const src = req.m['76536'] ? req.m['76536'].toString() : '';
    // Find all mapping dictionary objects like { a: "address", ... }
    const regex = /\{[a-zA-Z0-9_]+:"[a-zA-Z0-9_]+"(,[a-zA-Z0-9_]+:"[a-zA-Z0-9_]+"){4,\}\}/g;
    const matches = [];
    let match;
    while ((match = regex.exec(src)) !== null) {
      matches.push(match[0]);
    }

    return { totalMatches: matches.length, dictionaries: matches };
  })()`;

  const res = await cdpEval(expr);
  console.log('Total mapping dictionaries in 76536:', res.totalMatches);
  for (let i = 0; i < res.dictionaries.length; i++) {
    console.log(`\n--- Dictionary #${i+1} ---`);
    console.log(res.dictionaries[i]);
  }
}

main().catch(console.error);
