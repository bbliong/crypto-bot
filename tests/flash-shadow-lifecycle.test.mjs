import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FlashSyndicateRunner, KNOWN_SYNDICATE_WALLETS } from '../scripts/run-flash-syndicate.ts';
import { POST_EXIT_SHADOW, shouldStartPostExitShadow, shadowEntryFromTransaction, shadowRotationMatches } from '../scripts/flash-shadow-lifecycle.mjs';

const lead = KNOWN_SYNDICATE_WALLETS.find(w => w.role === 'LEAD_MM');
const bundler = KNOWN_SYNDICATE_WALLETS.find(w => w.role === 'BUNDLER');
const dev = KNOWN_SYNDICATE_WALLETS.find(w => w.role === 'DEV');
const flush = async () => { for (let i = 0; i < 25; i++) await Promise.resolve(); };
function harness(t) {
  const dir = mkdtempSync(join(tmpdir(), 'flash-shadow-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const intervals = new Set(), timeouts = new Set();
  t.mock.method(globalThis, 'setInterval', (fn, ms) => { const timer = { fn, ms }; intervals.add(timer); return timer; });
  t.mock.method(globalThis, 'clearInterval', timer => intervals.delete(timer));
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => { const timer = { fn, ms }; timeouts.add(timer); return timer; });
  t.mock.method(globalThis, 'clearTimeout', timer => timeouts.delete(timer));
  const runner = Object.create(FlashSyndicateRunner.prototype);
  Object.assign(runner, { dataDir: dir, settings: { targetDevWallet: dev.addr, targetMmWallet: lead.addr, stakeUsd: .5 },
    lanes: {}, detachedPositions: [], shadowRejectedWatches: new Map(), shadowActorEntries: new Map(), shadowActorCache: new Map(),
    shadowActorCacheAt: 0, lastShadowCheckpointAt: 0, page: null, solPriceUsd: 100,
    wsPoolTrackers: new Map(), closingLanes: new Set(), closingDetachedKeys: new Set(),
    logActivity() {}, persistMultiLaneState() {}, triggerAutoPromoteAsync() {}, ensureTokenSubscribed: async () => {} });
  const start = (mint = 'ShadowA', extra = {}) => runner.startShadowRejectedWatch({ mint, symbol: mint,
    poolCreatedAtMs: now - 60000, rejectReason: POST_EXIT_SHADOW, initLpPct: 50, firstPriceUsdRef: 1, originEntryAtMs: now - 60000, ...extra });
  return { dir, runner, start, intervals, timeouts, advance: ms => { now += ms; } };
}

test('priced emergency and post-rug protective paper exits start shadow while another lane holds', () => {
  const base = { pnlPercent: 13.43, exitPriceUsd: 1, isRealTrade: false, laneId: 'lane5', stillOpenElsewhere: true };
  assert.equal(shouldStartPostExitShadow({ ...base, reason: 'EMERGENCY_LP_REMOVE' }), true);
  assert.equal(shouldStartPostExitShadow({ ...base, reason: 'POST_RUG_CAP_60S' }), true);
  assert.equal(shouldStartPostExitShadow({ ...base, reason: 'RUGPULL_EMERGENCY_LP_REMOVE', pnlPercent: -100, exitPriceUsd: 0 }), false);
  assert.equal(shouldStartPostExitShadow({ ...base, reason: 'RUNNER_SHUTDOWN' }), false);
  assert.equal(shouldStartPostExitShadow({ ...base, reason: 'TAKE_PROFIT', laneId: 'lane1' }), false);
});

test('post-exit WS survives ten minutes and more than 300 samples; checkpoint resumes full history', t => {
  const h = harness(t); h.start();
  const watch = h.runner.shadowRejectedWatches.get('ShadowA');
  assert.equal(watch.timer, null); assert.equal(watch.ammPoller.ms, 10000);
  for (let i = 0; i < 350; i++) { h.advance(2000); h.runner.recordShadowPriceTick(watch, 1 + i / 100); }
  assert.equal(h.runner.shadowRejectedWatches.has('ShadowA'), true);
  assert.equal(watch.priceSnapshots.length, 300); assert.equal(watch.wsSampleCount, 350);
  h.runner.persistShadowState(true);
  const originalPoller = watch.ammPoller;
  h.runner.shadowRejectedWatches = new Map(); h.runner.shadowActorEntries = new Map();
  h.runner.restoreShadowWatches();
  const restored = h.runner.shadowRejectedWatches.get('ShadowA');
  assert.equal(restored.wsSampleCount, 350); assert.equal(restored.timer, null);
  assert.ok(restored.ammPoller !== originalPoller);
  h.advance(2000); h.runner.recordShadowPriceTick(restored, 5);
  h.runner.finalizeShadowRejectedWatch('ShadowA', 'LEAD_NEW_TOKEN');
  const record = JSON.parse(readFileSync(join(h.dir, 'rejected-watches.jsonl'), 'utf8'));
  assert.equal(record.priceSnapshots.length, 351);
  assert.equal(record.priceSnapshots[0].pnlPct, 0);
  assert.equal(record.priceSnapshots.at(-1).priceUsd, 5);
  assert.equal(record.routePollSeconds, 10);
  assert.deepEqual(JSON.parse(readFileSync(join(h.dir, 'shadow-active-state.json'))).watches, []);
});

test('ordinary new-token gates and rejected-entry queue cannot discard post-exit shadows', t => {
  const h = harness(t);
  for (let i = 0; i < 6; i++) h.start('Post' + i);
  h.runner.finalizeAllShadowWatchesOnNewToken('OtherToken');
  assert.equal(h.runner.shadowRejectedWatches.size, 6);
  h.start('Rejected', { rejectReason: 'LOW_LP' });
  assert.equal(h.runner.shadowRejectedWatches.get('Rejected').timer.ms, 600000);
});

test('graceful shutdown suspends rather than finalizes a shadow, and clears its poller', async t => {
  const h = harness(t); h.start();
  Object.assign(h.runner, { isRunning: true, pendingAdaptiveEntries: new Map(), priceSnapshotTimers: new Map(), rpcWs: null, browser: null, proxyWss: null, proxyServer: null });
  await h.runner.stop();
  assert.equal(h.intervals.size, 0);
  const checkpoint = JSON.parse(readFileSync(join(h.dir, 'shadow-active-state.json'), 'utf8'));
  assert.equal(checkpoint.watches.length, 1); assert.equal(checkpoint.watches[0].mint, 'ShadowA');
  assert.equal(checkpoint.watches[0].timer, undefined);
});

test('only fresh Dev/Lead entries into another mint end shadow and persist their evidence', t => {
  const h = harness(t); h.start();
  const event = { mint: 'OtherToken', maker: lead.addr, action: 'BUY', timestamp: Date.now() / 1000, signature: 'sig', source: 'TEST' };
  h.runner.observeShadowWalletEntry({ ...event, maker: bundler.addr });
  h.runner.observeShadowWalletEntry({ ...event, action: 'SELL' });
  h.runner.observeShadowWalletEntry({ ...event, timestamp: Date.now() / 1000 - 3600 });
  h.runner.observeShadowWalletEntry({ ...event, mint: 'ShadowA' });
  assert.equal(h.runner.shadowRejectedWatches.has('ShadowA'), true);
  h.runner.observeShadowWalletEntry(event);
  assert.equal(h.runner.shadowRejectedWatches.size, 0);
  assert.equal(h.intervals.size, 0);
  const record = JSON.parse(readFileSync(join(h.dir, 'rejected-watches.jsonl'), 'utf8'));
  assert.equal(record.endReason, 'LEAD_NEW_TOKEN'); assert.equal(record.endContext.mint, 'OtherToken');
  assert.equal(record.endContext.signature, 'sig'); assert.equal(record.removed, false);
});

test('a large LP withdrawal signal alone keeps post-exit WS alive', t => {
  const h = harness(t); h.start();
  h.runner.triggerEmergencyLpRemove('ShadowA', 'WS REMOVE 30.1 SOL');
  assert.equal(h.runner.shadowRejectedWatches.has('ShadowA'), true);
  assert.equal(h.runner.shadowRejectedWatches.get('ShadowA').removed, false);
  assert.equal(h.runner.shadowRejectedWatches.get('ShadowA').lpRemovalObserved, true);
  h.start('EmergencyPriced', { tracker: { removed: true, currentLpPct: 0, buyCount: 0, sellCount: 0, addBuySol: 0, addSellSol: 0, uniqueBuyers: [], syndicateBundlers: [], seenHashes: [] } });
  assert.equal(h.runner.shadowRejectedWatches.has('EmergencyPriced'), true);
});

test('shadow route polling ends only after two no-liquidity replies; a good quote resets the counter', async t => {
  const h = harness(t); let reply = { ok: false, error: 'little pool hit (v2)' }; let quotes = 0;
  h.runner.page = { isClosed: () => false, evaluate: async (_, args) => {
    if (typeof args === 'string') return { status: 200, code: 0, address: 'Pool' };
    quotes++; return reply;
  } };
  h.start(); await flush();
  const watch = h.runner.shadowRejectedWatches.get('ShadowA');
  assert.equal(watch.ammNoRouteCount, 1); assert.equal(quotes, 1);
  reply = { ok: true, impliedPriceUsd: 1.2 }; h.advance(10000); watch.ammPoller.fn(); await flush();
  assert.equal(watch.ammNoRouteCount, 0); assert.equal(quotes, 2);
  reply = { ok: false, error: 'no route' }; h.advance(10000); watch.ammPoller.fn(); await flush();
  assert.equal(h.runner.shadowRejectedWatches.has('ShadowA'), true);
  h.advance(10000); watch.ammPoller.fn(); await flush();
  assert.equal(h.runner.shadowRejectedWatches.has('ShadowA'), false);
  const record = JSON.parse(readFileSync(join(h.dir, 'rejected-watches.jsonl'), 'utf8'));
  assert.equal(record.endReason, 'AMM_NO_ROUTE_2X'); assert.equal(record.removed, true);
  assert.equal(record.ammSnapshots.length, 4); assert.equal(h.intervals.size, 0);
});

test('AMM observations keep streaming past the former 150-snapshot limit', async t => {
  const h = harness(t);
  h.runner.page = { isClosed: () => false, evaluate: async (_, args) => typeof args === 'string'
    ? { status: 200, code: 0, address: 'Pool' } : { ok: true, impliedPriceUsd: 1.2 } };
  h.start(); await flush();
  const watch = h.runner.shadowRejectedWatches.get('ShadowA');
  for (let i = 0; i < 160; i++) { h.advance(10000); watch.ammPoller.fn(); await flush(); }
  assert.equal(watch.ammSampleCount, 161); assert.equal(watch.ammSnapshots.length, 150);
  h.runner.finalizeShadowRejectedWatch('ShadowA', 'DEV_NEW_TOKEN');
  const record = JSON.parse(readFileSync(join(h.dir, 'rejected-watches.jsonl'), 'utf8'));
  assert.equal(record.ammSnapshots.length, 161); assert.equal(record.watchDurationSec, 1600);
});

test('RPC rotation requires a signer and token acquisition through a buy/swap, not a sell or transfer', () => {
  const tx = { blockTime: 1800000000, transaction: { message: { accountKeys: [{ pubkey: lead.addr, signer: true }] } },
    meta: { err: null, logMessages: ['Program log: Instruction: Buy'], preTokenBalances: [], postTokenBalances: [
      { mint: 'OtherToken', owner: lead.addr, uiTokenAmount: { amount: '100000' } },
    ] } };
  assert.equal(shadowEntryFromTransaction(tx, lead, 'OtherToken').mint, 'OtherToken');
  tx.meta.logMessages = ['Program log: Instruction: Transfer']; assert.equal(shadowEntryFromTransaction(tx, lead, 'OtherToken'), null);
  tx.meta.logMessages = ['Program log: Instruction: Swap']; tx.meta.preTokenBalances = structuredClone(tx.meta.postTokenBalances);
  tx.meta.postTokenBalances[0].uiTokenAmount.amount = '50000'; assert.equal(shadowEntryFromTransaction(tx, lead, 'OtherToken'), null);
  tx.meta.err = { InstructionError: [0, 'Failed'] }; assert.equal(shadowEntryFromTransaction(tx, lead, 'OtherToken'), null);
  tx.meta.err = null; tx.meta.logMessages = ['Program log: Instruction: InitializeCustomizablePool'];
  tx.transaction.message.accountKeys[0].pubkey = dev.addr;
  assert.equal(shadowEntryFromTransaction(tx, dev, 'NewCreatedToken').action, 'CREATE');
  tx.transaction.message.accountKeys[0] = { pubkey: 'UnrelatedWallet', signer: true };
  assert.equal(shadowEntryFromTransaction(tx, dev, 'NewCreatedToken'), null);
});

test('PumpSwap lead accepts a signed acquisition through a reversed pool', () => {
  const pump = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
  const sol = 'So11111111111111111111111111111111111111112';
  const monitored = { ...lead, pumpSwapBuyOnly: true };
  const balance = (mint, owner, amount) => ({ mint, owner, uiTokenAmount: { amount } });
  const tx = {
    blockTime: 1800000000,
    transaction: { message: {
      accountKeys: [{ pubkey: 'PoolCreator', signer: true }, { pubkey: lead.addr, signer: true }],
      instructions: [{ programId: pump, accounts: ['TargetPool'] }],
    } },
    meta: {
      err: null,
      logMessages: [`Program ${pump} invoke [1]`, 'Program log: Instruction: Sell'],
      preTokenBalances: [balance(sol, 'TargetPool', '55'), balance('TargetMint', 'TargetPool', '100')],
      postTokenBalances: [balance(sol, 'TargetPool', '90'), balance('TargetMint', 'TargetPool', '70'),
        balance('TargetMint', lead.addr, '30')],
    },
  };
  assert.deepEqual(shadowEntryFromTransaction(tx, monitored, 'UnrelatedMint'),
    { mint: 'TargetMint', action: 'BUY', eventAtMs: 1800000000000, pool: 'TargetPool' });
  tx.transaction.message.accountKeys[1].signer = false;
  assert.equal(shadowEntryFromTransaction(tx, monitored, 'TargetMint'), null);
  tx.transaction.message.accountKeys[1].signer = true;
  tx.meta.postTokenBalances[0].uiTokenAmount.amount = '54';
  assert.equal(shadowEntryFromTransaction(tx, monitored, 'TargetMint'), null);
});

test('rotation timestamps reject stale and future events even when a token address differs', () => {
  const watch = { mint: 'A', rejectedAtMs: 1800000000000 };
  const event = { mint: 'B', role: 'DEV', action: 'CREATE', eventAtMs: 1800000001000, observedAtMs: 1800000001000 };
  assert.equal(shadowRotationMatches(watch, event), true);
  assert.equal(shadowRotationMatches(watch, { ...event, eventAtMs: 1799999900000 }), false);
  assert.equal(shadowRotationMatches(watch, { ...event, eventAtMs: 1800000999000 }), false);
});
