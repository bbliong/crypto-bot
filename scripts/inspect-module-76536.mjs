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

    // Let's inspect Module 27965 and 76536
    const src27965 = req.m['27965'] ? req.m['27965'].toString() : '';
    const src76536 = req.m['76536'] ? req.m['76536'].toString() : '';

    return {
      len27965: src27965.length,
      snippet27965: src27965.slice(0, 2000),
      len76536: src76536.length,
      snippet76536: src76536.slice(0, 2500)
    };
  })()`;

  const res = await cdpEval(expr);
  console.log('Module 27965 snippet:');
  console.log(res.snippet27965);
  console.log('\n======================================================');
  console.log('Module 76536 snippet:');
  console.log(res.snippet76536);
}

main().catch(console.error);
