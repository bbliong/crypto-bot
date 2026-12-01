#!/usr/bin/env node
// Public RPC evidence collection only. No worker or policy writes.
import fs from 'node:fs';
import path from 'node:path';
const [reportDir, cacheDir] = process.argv.slice(2);
if (!reportDir || !cacheDir) throw Error('Usage: report_dir cache_dir');
const wallets = ['HZ4cWeDWyuQvvo1Q4eKxrWPUBgjstK8mWwxeSnSKdh4j', 'GVasLi2gqbRLnYhhEZz2SLURSCAznut6jMruHXuhNQdo', 'EzBmKxAY8HCPttYsxk5Zdi5MQ6d7jFdAKuR74vf6xyQY'];
const audit = JSON.parse(fs.readFileSync(path.join(reportDir, 'lead-whale-audit.json')));
const startMs = Date.parse(audit.startWib.replace(' ', 'T') + '+07:00');
const endMs = Date.parse(audit.endWib.replace(' ', 'T') + '+07:00');
fs.mkdirSync(path.join(cacheDir, 'tx'), {recursive: true});
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function rpc(method, params) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const r = await fetch('https://solana-rpc.publicnode.com', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params}), signal: AbortSignal.timeout(20000)});
      if (!r.ok) throw Error('HTTP ' + r.status);
      const d = await r.json();
      if (d.error || d.result === null) throw Error(JSON.stringify(d.error || 'Null result'));
      return d.result;
    } catch (e) { if (attempt === 4) throw e; await sleep(800 * (attempt + 1)); }
  }
}
const coverage = [];
for (const wallet of wallets) {
  const out = path.join(cacheDir, 'signatures-' + wallet + '.json');
  if (fs.existsSync(out)) { coverage.push(JSON.parse(fs.readFileSync(out))); continue; }
  let before, all = [], pages = 0, complete = false;
  while (!complete) {
    const first = path.join(cacheDir, 'first-' + wallet + '.json');
    const page = !before && fs.existsSync(first) ? JSON.parse(fs.readFileSync(first)) : await rpc('getSignaturesForAddress', [wallet, {limit: 1000, ...(before ? {before} : {})}]);
    pages++;
    all.push(...page);
    complete = page.length < 1000 || page.some(s => s.blockTime !== null && s.blockTime * 1000 < startMs);
    if (!complete) { before = page.at(-1).signature; if (pages > 100) throw Error('Pagination safety limit'); }
  }
  if (all.some(s => s.blockTime === null)) throw Error('Unknown transaction times require manual resolution');
  const selected = all.filter(s => !s.err && startMs <= s.blockTime * 1000 && s.blockTime * 1000 <= endMs);
  const item = {wallet, startMs, endMs, pages, fetchedSignatureCount: all.length, paginationComplete: complete, selected};
  fs.writeFileSync(out, JSON.stringify(item, null, 2)); coverage.push(item);
  console.log('Signatures', wallet, 'pages', pages, 'in-window', selected.length);
}
const sigs = [...new Set(coverage.flatMap(c => c.selected.map(s => s.signature)))];
const prior = ['/tmp/crypto-landmark-audit-20261201/tx', '/tmp/crypto-flow-audit-20261201/tx', '/tmp/crypto-audit-20261201/tx', '/tmp/crypto-audit-20261201/removal-tx'];
let next = 0, done = 0, reused = 0;
async function worker() {
  while (next < sigs.length) {
    const sig = sigs[next++], target = path.join(cacheDir, 'tx', sig + '.json');
    if (!fs.existsSync(target)) {
      const old = prior.map(d => path.join(d, sig + '.json')).find(p => fs.existsSync(p));
      if (old) { fs.linkSync(old, target); reused++; }
      else { const tx = await rpc('getTransaction', [sig, {encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed'}]); fs.writeFileSync(target, JSON.stringify(tx)); }
    }
    done++;
    if (done % 100 === 0 || done === sigs.length) console.log('Transactions', done, '/', sigs.length, 'reused', reused);
  }
}
await Promise.all(Array.from({length: 6}, worker));
fs.writeFileSync(path.join(cacheDir, 'manifest.json'), JSON.stringify({startMs, endMs, coverage, transactions: sigs.length, reused}, null, 2));
console.log('COMPLETE', sigs.length);
