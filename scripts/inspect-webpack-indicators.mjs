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
    const results = {};
    
    // 1. Check window.webpackChunk_N_E
    if (window.webpackChunk_N_E) {
      results.webpackChunkCount = window.webpackChunk_N_E.length;
    }
    
    // 2. Search for all API endpoint strings in scripts or webpack modules
    const endpoints = new Set();
    const modules = window.webpackChunk_N_E || [];
    
    // Search webpack module cache if available
    let webpackRequire = null;
    try {
      window.webpackChunk_N_E.push([['__eval_probe__'], {}, (req) => { webpackRequire = req; }]);
    } catch (e) {}

    if (webpackRequire && webpackRequire.c) {
      results.cachedModulesCount = Object.keys(webpackRequire.c).length;
      const modIds = Object.keys(webpackRequire.c);
      
      const apiMatches = [];
      const smartMatches = [];
      const indicatorMatches = [];

      for (const id of modIds) {
        const mod = webpackRequire.c[id];
        if (!mod || !mod.exports) continue;
        const exportsStr = typeof mod.exports === 'object' ? JSON.stringify(Object.keys(mod.exports)) : '';
        
        // Search exports functions / objects
        for (const [k, v] of Object.entries(mod.exports)) {
          if (typeof v === 'string') {
            if (v.includes('/api/') || v.includes('token_') || v.includes('smart_') || v.includes('wallet_')) {
              endpoints.add(v);
            }
          } else if (typeof v === 'object' && v !== null) {
            for (const [subK, subV] of Object.entries(v)) {
              if (typeof subV === 'string' && (subV.includes('/api/') || subV.includes('token_') || subV.includes('smart_'))) {
                endpoints.add(subV);
              }
            }
          }
        }
      }
      results.endpoints = Array.from(endpoints).slice(0, 100);
    }
    
    return results;
  })()`;

  const res = await cdpEval(expr);
  console.log('Webpack evaluation result:');
  console.log('Cached modules:', res.cachedModulesCount);
  console.log('Endpoints found:', res.endpoints?.length);
  if (res.endpoints) {
    for (const ep of res.endpoints) {
      console.log('  ', ep);
    }
  }
}

main().catch(console.error);
