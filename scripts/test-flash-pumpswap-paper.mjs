import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FlashPumpSwapPaper, preEntryDump, directExitReason } from './flash-pumpswap-paper.mjs';
import { selectSellQuote } from './flash-swap-route-audit.mjs';
import { DEV_HOLDING_BAND_DEFAULTS, classifyDevHoldingBand } from './flash-dev-holding-band.mjs';

test('the direct comparison retains the band cap independently of the symbol guard', () => {
  const position = { entryAtMs: 1_000, poolCreatedAtMs: 0, guard: { enabled: false },
    devHoldingBand: classifyDevHoldingBand(61.4, DEV_HOLDING_BAND_DEFAULTS) };
  const policy = { hardTimeoutSeconds: 295, maxPoolAgeSeconds: 640, tpPercent: 60, stopLossPercent: -20 };
  const signal = { position, policy, now: 60_999, pnlPct: 0 };
  assert.equal(directExitReason(signal), undefined);
  assert.equal(directExitReason({ ...signal, now: 61_000 }), 'DEV_HOLDING_BAND_CAP_60S');
  assert.equal(directExitReason({ ...signal, now: 46_000, policy: { ...policy, hardTimeoutSeconds: 45 } }), 'TIMEOUT_45S');
});

test('pre-dump baseline only uses observations from this pool known at entry', () => {
  const points = [
    { pool: 'A', atMs: 1, spotSol: 100 },
    { pool: 'B', atMs: 2, spotSol: 150 },
    { pool: 'A', atMs: 3, spotSol: 60 },
    { pool: 'A', atMs: 8, spotSol: 110 },
  ];
  assert.equal(preEntryDump(points, 'A', 5).targetSol, 98);
  assert.equal(preEntryDump(points, 'A', 8), undefined);
  assert.equal(preEntryDump(points, 'B', 5), undefined);
});

test('the paper recovery variant can exit earlier while the control and its original TP remain open', () => {
  const position = { guard: {}, entryAtMs: 1000, poolCreatedAtMs: 0, peakPnlPct: 25 };
  const policy = { tpPercent: 60, stopLossPercent: -20, hardTimeoutSeconds: 90, maxPoolAgeSeconds: 120 };
  const signal = { position, policy, now: 2000, pnlPct: 25, spotSol: 98 };
  assert.equal(directExitReason(signal), undefined);
  assert.equal(directExitReason({ ...signal, recovery: { targetSol: 98 } }), 'PRE_DUMP_RECOVERY');
  assert.equal(directExitReason({ ...signal, recovery: { targetSol: 98 }, pnlPct: -20 }), 'STOP_LOSS');
  assert.equal(directExitReason({ ...signal, recovery: { targetSol: 98 }, pnlPct: 60 }), 'TAKE_PROFIT');
});

test('a tiny residual pool or RPC failure never opens a simulated buy', async () => {
  const events = [];
  const options = { audit: { id: '1', mint: 'M', symbol: 'M', rulesPassedAtMs: 0 },
    tracker: { pumpSwapPoolAddress: 'P' }, check: () => null, stakeUsd: .5 };
  const paper = new FlashPumpSwapPaper({ read: async () => ({
    reserveSol: 1e-9, buy() { throw Error('must skip'); },
  }), record: event => events.push(event), solUsd: () => 71 });
  await paper.enter(options);
  assert.equal(events.at(-1).reason, 'RESERVE_BELOW_STAKE');
  paper.read = async () => { throw Error('RPC_TIMEOUT'); };
  await paper.enter(options);
  assert.equal(events.at(-1).reason, 'RPC_TIMEOUT');
  assert.equal(paper.positions.size, 0);
});

test('when the requested sell pool is unavailable, choose the usable fallback', async () => {
  const quote = (outAmount, pool) => ({ ok: true, quote: { outAmount },
    routeData: { quote: { routePlan: [{ swapInfo: { ammKey: pool } }] } } });
  const fallback = quote('24988', 'B');
  const phases = [];
  const res = await selectSellQuote({ pool: 'A', mint: 'M',
    primary: async () => ({ ok: false, error: 'no route' }), fallback: async () => fallback,
    record: phase => phases.push(phase),
  });
  assert.equal(res, fallback);
  assert.deepEqual(phases, ['PRIMARY', 'FALLBACK']);
  const first = quote('24989', 'C');
  assert.equal(await selectSellQuote({ pool: 'A', mint: 'M',
    primary: async () => first, fallback: async () => fallback }), first);
});
