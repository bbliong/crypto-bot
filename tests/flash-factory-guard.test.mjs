import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFactoryGuardConfig, factoryPositionState, positionPoolAgeExitCapSeconds,
  factoryStarterSkip, factoryEntryAgeBlockReason, FactoryPoolVenueResolver, METEORA_DAMM_V2_PROGRAM } from '../scripts/flash-factory-guard.mjs';
import { gmgnCreatorFromSecurity } from '../scripts/flash-adaptive-behavior.mjs';

const creator = 'B78Yg9HB2aZSBPjSc77VQGzzPeBCnxwPq6SBZT9FxkYt';
const config = { enabled: true, wallets: [creator, '8fknEDnEmPhvkb9qU3baBRv9owhsymWQvqDeMXi2Mr6w'],
  freshPoolAgeCapSeconds: 60, freshMaxEntryPoolAgeSeconds: 60, reentryPoolAgeCapSeconds: 150,
  starterSkipEnabled: true, starterSkipMaxPoolAgeSeconds: 60 };

test('factory config requires a complete valid opt-in and reloads each entry', t => {
  const dir = mkdtempSync(join(tmpdir(), 'factory-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'adaptive-behavior-config.json');
  const put = c => writeFileSync(file, JSON.stringify({ factoryGuard: c }));
  assert.equal(readFactoryGuardConfig(dir), null);
  const invalid = [null, [], {}, { ...config, enabled: false }, { ...config, enabled: 'true' },
    { ...config, wallets: [] }, { ...config, wallets: ['bad'] }, { ...config, wallets: [null] },
    { ...config, starterSkipEnabled: 'false' }];
  for (const key of ['freshPoolAgeCapSeconds', 'freshMaxEntryPoolAgeSeconds', 'reentryPoolAgeCapSeconds', 'starterSkipMaxPoolAgeSeconds']) {
    for (const bad of [undefined, null, 0, -1, '60', Infinity]) invalid.push({ ...config, [key]: bad });
  }
  for (const value of invalid) { put(value); assert.equal(readFactoryGuardConfig(dir), null, JSON.stringify(value)); }
  writeFileSync(file, '{'); assert.equal(readFactoryGuardConfig(dir), null);
  put(config); assert.deepEqual(readFactoryGuardConfig(dir), config);
  put({ ...config, freshPoolAgeCapSeconds: 45 }); assert.equal(readFactoryGuardConfig(dir).freshPoolAgeCapSeconds, 45);
  put({ ...config, starterSkipEnabled: false }); assert.equal(readFactoryGuardConfig(dir).starterSkipEnabled, false);
});

test('GMGN creator resolution uses explicit evidence, skips malformed candidates and never guesses the dev', () => {
  assert.equal(gmgnCreatorFromSecurity({ dev: { creator_address: '  A  ' }, stat: { creator: 'B' } }), 'A');
  assert.equal(gmgnCreatorFromSecurity({ dev: { creator_address: {} }, stat: { creator: 'B' } }), 'B');
  assert.equal(gmgnCreatorFromSecurity({ holders: [{ is_creator: true }, { maker_token_tags: ['creator'], address: 'C' }] }), 'C');
  assert.equal(gmgnCreatorFromSecurity({ holders: [{ address: 'target-dev', maker_token_tags: ['dev_team'] }] }), null);
  for (const res of [null, {}, { holders: {} }, { holders: [null] }]) assert.equal(gmgnCreatorFromSecurity(res), null);
});

for (const [label, who, opts, expected] of [
  ['fresh', creator, {}, 60], ['short policy', creator, { policyCap: 40 }, 40],
  ['reentry', creator, { reentryCap: 300 }, 150], ['short reentry allowance', creator, { reentryCap: 120 }, 120],
  ['fresh BAND', creator, { devHoldingBand: { timeoutCapSeconds: 60 } }, 60],
  ['short BAND deadline', creator, { devHoldingBand: { timeoutCapSeconds: 20 } }, 54],
  ['reentry BAND deadline', creator, { reentryCap: 300, entryTime: 100_000, devHoldingBand: { timeoutCapSeconds: 30 } }, 130],
  ['non-factory', 'other', {}, undefined], ['unknown creator', null, {}, undefined],
]) {
  test(`factory cap: ${label}`, () => {
    const state = factoryPositionState(config, who, { policyCap: 100, entryTime: 34_000, poolCreatedAtMs: 0, ...opts });
    assert.equal(state.factoryPool, expected === undefined ? undefined : true);
    assert.equal(state.factoryExitCapSeconds, expected);
    const pos = { laneId: 'lane5', entryTime: opts.entryTime ?? 34_000, poolCreatedAtMs: 0,
      devHoldingBand: opts.devHoldingBand, behaviorState: { ...state, reentryPoolAgeCapSeconds: opts.reentryCap } };
    assert.equal(positionPoolAgeExitCapSeconds(pos, opts.policyCap ?? 100), expected ?? 100);
    assert.equal(positionPoolAgeExitCapSeconds({ ...pos, laneId: 'lane4' }, 100), 100);
    if (expected) assert.equal(positionPoolAgeExitCapSeconds(pos, 25), opts.reentryCap ? expected : 25);
  });
}

test('disabled guard leaves legacy fresh/reentry caps unchanged, including restored older positions', () => {
  assert.deepEqual(factoryPositionState(null, creator, { policyCap: 100 }), {});
  for (const state of [undefined, {}, { factoryPool: true, factoryExitCapSeconds: '60' }]) {
    assert.equal(positionPoolAgeExitCapSeconds({ laneId: 'lane5', behaviorState: state }, 100), 100);
  }
  assert.equal(positionPoolAgeExitCapSeconds({ laneId: 'lane5', behaviorState: { reentryPoolAgeCapSeconds: 300 } }, 100), 300);
});

test('starter skip needs all predicates, including exact program identity and fresh age', () => {
  for (const age of [0, 34, 40, 60]) assert.equal(factoryStarterSkip(config, creator, METEORA_DAMM_V2_PROGRAM, age), true);
  for (const [cfg, who, program, age, reentry] of [
    [null, creator, METEORA_DAMM_V2_PROGRAM, 34], [config, 'other', METEORA_DAMM_V2_PROGRAM, 34],
    [{ ...config, starterSkipEnabled: false }, creator, METEORA_DAMM_V2_PROGRAM, 34],
    [config, creator, 'PumpSwap', 34], [config, creator, null, 34],
    [config, creator, 'Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB', 34],
    [config, creator, METEORA_DAMM_V2_PROGRAM, 60.001], [config, creator, METEORA_DAMM_V2_PROGRAM, NaN],
    [config, creator, METEORA_DAMM_V2_PROGRAM, -1], [config, creator, METEORA_DAMM_V2_PROGRAM, 34, true],
  ]) assert.equal(factoryStarterSkip(cfg, who, program, age, reentry), false);
});

test('factory entry age gate is fresh-only, inclusive at 60 and independent of general policy', () => {
  assert.equal(factoryEntryAgeBlockReason(config, creator, 60), undefined);
  assert.equal(factoryEntryAgeBlockReason(config, creator, 60.001), 'FACTORY_ENTRY_TOO_OLD');
  for (const [cfg, who, age, reentry] of [[null, creator, 90], [config, 'other', 90], [config, null, 90],
    [config, creator, 90, true], [config, creator, NaN]]) assert.equal(factoryEntryAgeBlockReason(cfg, who, age, reentry), undefined);
});

test('RPC venue cache separates mints and pools; unknown/error responses are retried', async () => {
  const calls = [];
  let owner = METEORA_DAMM_V2_PROGRAM;
  const resolver = new FactoryPoolVenueResolver(async pool => { calls.push(pool); if (owner === 'ERROR') throw Error(); return owner; },
    { [METEORA_DAMM_V2_PROGRAM]: {}, PUMP_PROGRAM: {} });
  assert.equal(await resolver.resolve('mint', 'pool1'), METEORA_DAMM_V2_PROGRAM);
  owner = 'PUMP_PROGRAM';
  assert.equal(await resolver.resolve('mint', 'pool1'), METEORA_DAMM_V2_PROGRAM);
  assert.equal(calls.length, 1);
  assert.equal(await resolver.resolve('mint', 'pool2'), 'PUMP_PROGRAM');
  assert.equal(await resolver.resolve('other-mint', 'pool1'), 'PUMP_PROGRAM');
  for (const failure of ['ERROR', 'Tokenkeg', null]) {
    owner = failure; assert.equal(await resolver.resolve('missing', 'pool3'), null);
  }
  owner = METEORA_DAMM_V2_PROGRAM;
  assert.equal(await resolver.resolve('missing', 'pool3'), owner);
  assert.equal(await resolver.resolve('missing', undefined), null);
});


test('open factory fresh positions continue following policy reviews within their captured factory/BAND limits', () => {
  const state = factoryPositionState(config, creator, { policyCap: 40, entryTime: 34_000, poolCreatedAtMs: 0 });
  const pos = { laneId: 'lane5', behaviorState: state, entryTime: 34_000, poolCreatedAtMs: 0 };
  assert.equal(state.factoryExitCapSeconds, 40); // entry audit remains unchanged
  assert.equal(positionPoolAgeExitCapSeconds(pos, 100), 60);
  assert.equal(positionPoolAgeExitCapSeconds(pos, 30), 30);
  pos.devHoldingBand = { timeoutCapSeconds: 20 };
  assert.equal(positionPoolAgeExitCapSeconds(pos, 100), 54);
  assert.equal(state.factoryExitCapSeconds, 40);
});
