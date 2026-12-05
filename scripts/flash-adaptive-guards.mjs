import { readdirSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJson, atomicJson, symbolKey, enrichTrade } from './flash-metadata.mjs';
export const GUARD_DEFAULTS = { enabled: false, firstSymbolSeconds: 90, postRugSeconds: 60 };
export function guardConfig(dir) { return { ...GUARD_DEFAULTS, ...readJson(join(dir, 'adaptive-guard-config.json')) }; }
export function storedFlashTrades(dir) {
  const sources = [];
  function walk(folder) {
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.startsWith('trades.jsonl') || name.startsWith('flash-multi-lane-state.json')) sources.push(path);
    }
  }
  walk(dir);
  const priority = path => path === join(dir, 'trades.jsonl') ? 0 : path.endsWith('/trades.jsonl') ? 1 : path.includes('/trades.jsonl') ? 2 : 3;
  sources.sort((a, b) => priority(a) - priority(b) || statSync(b).mtimeMs - statSync(a).mtimeMs);
  const unique = new Map(); const cache = readJson(join(dir, 'token-metadata-cache.json'));
  for (const path of sources) {
    let rows;
    try { rows = path.includes('/trades.jsonl') ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map(JSON.parse)
      : Object.values(readJson(path).lanes || {}).flatMap(lane => lane.closedTrades || []); } catch { continue; }
    for (const t of rows) {
      if (!t.laneId || !t.mint || !Number.isFinite(t.entryTime) || !Number.isFinite(t.exitTime)) continue;
      const key = [t.laneId, t.mint, t.entryTime].join(':');
      if (!unique.has(key)) unique.set(key, enrichTrade(t, cache));
    }
  }
  return [...unique.values()].sort((a, b) => a.entryTime - b.entryTime);
}
export function emptyGuardState() { return { version: 1, seenSymbols: {}, seenMints: {}, pendingPostRug: null }; }
export function assignEntryGuard(state, trade, config) {
  if (!config.enabled) return { enabled: false };
  const key = symbolKey(trade.symbol);
  const isReentry = /^REENTRY_\d+$/.test(trade.entryClass || '');
  const firstSymbol = !isReentry && (key ? !state.seenSymbols[key] : !state.seenMints[trade.mint]);
  const trigger = state.pendingPostRug;
  const capSeconds = Math.min(firstSymbol ? config.firstSymbolSeconds : Infinity, trigger ? config.postRugSeconds : Infinity);
  const guard = { enabled: true, assignedAtMs: trade.entryTime, symbolKey: key, firstSymbol,
    unresolvedSymbol: !key, postRug: !!trigger, trigger, capSeconds: Number.isFinite(capSeconds) ? capSeconds : null };
  if (key && !state.seenSymbols[key]) state.seenSymbols[key] = { mint: trade.mint, entryTime: trade.entryTime };
  state.seenMints[trade.mint] = { symbol: trade.symbol, entryTime: trade.entryTime };
  state.pendingPostRug = null;
  return guard;
}
export function observeGuardExit(state, trade) {
  if (Number(trade.pnlPercent) <= -99) state.pendingPostRug = { mint: trade.mint, symbol: trade.symbol, exitTime: trade.exitTime };
}
export function bootstrapGuardState(trades, cutoffMs = Infinity) {
  const state = emptyGuardState(); const events = [];
  for (const t of trades.filter(t => t.laneId === 'lane5')) {
    events.push({ time: t.entryTime, type: 'entry', trade: t }, { time: t.exitTime, type: 'exit', trade: t });
  }
  events.sort((a, b) => a.time - b.time || (a.type === 'exit' ? -1 : 1));
  for (const e of events.filter(e => e.time < cutoffMs)) {
    if (e.type === 'entry') assignEntryGuard(state, e.trade, { ...GUARD_DEFAULTS, enabled: true });
    else observeGuardExit(state, e.trade);
  }
  return state;
}
export function effectiveHoldSeconds(policyHold, guard) {
  return Math.min(policyHold, guard?.enabled && guard.capSeconds > 0 ? guard.capSeconds : Infinity);
}
export function holdExitReason(policyHold, guard) {
  const hold = effectiveHoldSeconds(policyHold, guard);
  return guard?.enabled && guard.capSeconds > 0 && hold === guard.capSeconds
    ? guard.postRug ? 'POST_RUG_CAP_' + hold + 'S' : 'FIRST_SYMBOL_CAP_' + hold + 'S' : 'TIMEOUT_' + hold + 'S';
}
export class AdaptiveGuardStore {
  constructor(dir) {
    this.path = join(dir, 'adaptive-guard-state.json'); this.config = guardConfig(dir);
    this.state = readJson(this.path, null) || bootstrapGuardState(storedFlashTrades(dir));
    if (this.config.enabled) this.save();
  }
  save() { atomicJson(this.path, this.state); }
  enter(trade) {
    if (!this.config.enabled) return { enabled: false };
    const next = structuredClone(this.state); const guard = assignEntryGuard(next, trade, this.config);
    atomicJson(this.path, next); this.state = next; return guard;
  }
  exit(trade) {
    if (!this.config.enabled) return;
    const next = structuredClone(this.state); observeGuardExit(next, trade);
    atomicJson(this.path, next); this.state = next;
  }
  resolveSymbol(mint, symbol) {
    const key = symbolKey(symbol); const seen = this.state.seenMints[mint];
    if (!this.config.enabled || !key || !seen || this.state.seenSymbols[key]) return;
    this.state.seenSymbols[key] = { mint, entryTime: seen.entryTime }; this.save();
  }
}
