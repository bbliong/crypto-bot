import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
export function readJson(path, fallback = {}) {
  if (!existsSync(path)) return fallback;
  return JSON.parse(readFileSync(path, 'utf8'));
}
export function atomicJson(path, value) {
  const temp = path + '.' + process.pid + '.tmp';
  writeFileSync(temp, JSON.stringify(value, null, 2) + '\n');
  renameSync(temp, path);
}
export function symbolKey(value) {
  const s = String(value || '').normalize('NFKC').trim().toLowerCase();
  return s && !['syndicate', 'unknown', 'token'].includes(s) ? s : null;
}
export function enrichTrade(trade, cache = {}) {
  const meta = cache[trade.mint];
  if (!symbolKey(meta?.symbol)) return trade;
  return { ...trade, symbol: meta.symbol, tokenName: meta.name || trade.tokenName,
    metadataSource: meta.source, metadataObservedAtMs: meta.observedAtMs };
}
export class FlashMetadataStore {
  constructor(dir) { this.path = join(dir, 'token-metadata-cache.json'); this.cache = readJson(this.path); this.pending = new Map(); }
  async resolve(page, mint) {
    if (symbolKey(this.cache[mint]?.symbol)) return this.cache[mint];
    if (this.pending.has(mint)) return this.pending.get(mint);
    const task = (async () => {
      let meta = null;
      if (page && !page.isClosed()) {
        try {
          meta = await page.evaluate(async m => {
            const res = await fetch('/api/v1/token_info/sol/' + m, { credentials: 'include', signal: AbortSignal.timeout(2200) });
            const body = await res.json(); const d = body?.data;
            if (!res.ok || body?.code !== 0 || d?.address !== m) return null;
            return { symbol: d.symbol, name: d.name, pairCreatedAtMs: null, source: 'gmgn_token_info' };
          }, mint);
        } catch {}
      }
      if (!symbolKey(meta?.symbol)) {
        try {
          const res = await fetch('https://api.dexscreener.com/latest/dex/tokens/' + mint, { signal: AbortSignal.timeout(2500) });
          const data = await res.json();
          const pair = (data?.pairs || []).find(p => p.baseToken?.address === mint);
          if (pair) meta = { symbol: pair.baseToken.symbol, name: pair.baseToken.name, pairCreatedAtMs: pair.pairCreatedAt || null, source: 'dexscreener' };
        } catch {}
      }
      if (symbolKey(meta?.symbol)) {
        meta = { ...meta, mint, observedAtMs: Date.now() }; this.cache[mint] = meta; atomicJson(this.path, this.cache); return meta;
      }
      return { mint, symbol: 'SYNDICATE', name: 'Syndicate Token', pairCreatedAtMs: null, source: 'unresolved' };
    })();
    this.pending.set(mint, task);
    try { return await task; } finally { this.pending.delete(mint); }
  }
}
