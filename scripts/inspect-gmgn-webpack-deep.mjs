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
    // Probe webpack runtime
    let req;
    window.webpackChunk_N_E.push([['probe_' + Date.now()], {}, (r) => { req = r; }]);
    if (!req) return { error: 'No webpack require' };

    const moduleIds = Object.keys(req.m);
    const indicators = [];
    const keywords = ['smart', 'risk', 'security', 'score', 'indicator', 'honeypot', 'rug', 'wash', 'dev_', 'creator_', 'holder_', 'bundler_'];

    // Search through cached modules
    const cached = req.c || {};
    const loadedIds = Object.keys(cached);

    const findings = {
      totalModules: moduleIds.length,
      loadedModules: loadedIds.length,
      matches: []
    };

    for (const id of loadedIds) {
      const exp = cached[id]?.exports;
      if (!exp) continue;
      
      const checkObj = (obj, path = '') => {
        if (!obj || typeof obj !== 'object') return;
        for (const [k, v] of Object.entries(obj)) {
          const lowerK = k.toLowerCase();
          for (const kw of keywords) {
            if (lowerK.includes(kw)) {
              findings.matches.push({ id, path: path ? path + '.' + k : k, type: typeof v, valuePreview: typeof v === 'function' ? 'function' : String(v).slice(0, 100) });
              break;
            }
          }
          if (v && typeof v === 'object' && path.split('.').length < 2) {
            checkObj(v, path ? path + '.' + k : k);
          }
        }
      };
      
      checkObj(exp);
      if (findings.matches.length > 150) break;
    }

    return findings;
  })()`;

  const res = await cdpEval(expr);
  console.log('Total modules:', res.totalModules);
  console.log('Loaded modules:', res.loadedModules);
  console.log('Matches found:', res.matches?.length);
  if (res.matches) {
    for (const m of res.matches.slice(0, 40)) {
      console.log(`  [${m.id}] ${m.path} (${m.type}): ${m.valuePreview}`);
    }
  }
}

main().catch(console.error);
