import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {MultiScenarioDryRunEngine} from '../src/multi-scenario-dryrun-engine.ts';

test('bundler research archive preserves the complete GMGN token_stat payload', async () => {
  const scratch = process.env.TMPDIR || os.tmpdir();
  const dir = fs.mkdtempSync(path.join(scratch, 'bundler-research-raw-'));
  const engine = new MultiScenarioDryRunEngine(dir);
  const payload = {
    holder_count: 19,
    bluechip_owner_count: 0,
    bluechip_owner_percentage: 0,
    signal_count: 0,
    degen_call_count: 0,
    top_rat_trader_percentage: 0,
    top_bundler_trader_percentage: 0.0625,
    top_entrapment_trader_percentage: 0,
    top_bot_degen_percentage: 0,
    creator_created_count: 25,
    bot_degen_count: 1,
    bot_degen_rate: 0,
    fresh_wallet_rate: 0.0742,
    top_10_holder_rate: 0.0742,
    dev_team_hold_rate: 0.0645,
    creator_hold_rate: 0.0645,
    creator_token_balance: '56050479.549',
    private_vault_hold_rate: 0,
    top70_sniper_hold_rate: 0.0645,
    future_provider_field: {preserved: true},
    nullable_field: null
  };
  engine.queryGmgnTokenStatRaw = async () => payload;
  engine.startBundlerResearchTracker('mint_raw_archive_test', 'RAW');
  const timer = engine.bundlerResearchTrackers.get('mint_raw_archive_test')?.timer;

  try {
    await new Promise(resolve => setTimeout(resolve, 0));
    if (timer) clearInterval(timer);
    const archivePath = path.join(dir, 'research-bundler-timeseries.jsonl');
    const rows = fs.readFileSync(archivePath, 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].rawTokenStat, payload);
    assert.equal(rows[0].holders, 19);
    assert.equal(rows[0].snipers, 6.45);
    assert.equal(rows[0].bundlerPct, 6.25);
  } finally {
    if (timer) clearInterval(timer);
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('focused research poller continues past 300 samples and rotates when whale opens another mint', async () => {
  const scratch = process.env.TMPDIR || os.tmpdir();
  const dir = fs.mkdtempSync(path.join(scratch, 'bundler-focus-'));
  const engine = new MultiScenarioDryRunEngine(dir);
  const payload = {holder_count: 10, top_bundler_trader_percentage: '0.1', top70_sniper_hold_rate: '0.02'};
  engine.queryGmgnTokenStatRaw = async () => payload;
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const timers = [];
  globalThis.setInterval = (fn, delay) => {
    const timer = {fn, delay, cleared: false, unref() {}};
    timers.push(timer);
    return timer;
  };
  globalThis.clearInterval = (timer) => { timer.cleared = true; };

  try {
    engine.setResearchFocus('mint_a', 'A');
    await new Promise(resolve => setImmediate(resolve));
    const timerA = timers[0];
    assert.equal(timerA.delay, 5000, 'focused token-stat poll cadence is five seconds');
    const stateA = engine.bundlerResearchTrackers.get('mint_a');
    stateA.sampleCount = 300;
    await timerA.fn();
    assert.equal(stateA.sampleCount, 301);
    assert.equal(engine.bundlerResearchTrackers.has('mint_a'), true);

    engine.setResearchFocus('mint_b', 'B');
    assert.equal(timerA.cleared, true);
    assert.equal(engine.bundlerResearchTrackers.has('mint_a'), false);
    assert.equal(engine.bundlerResearchTrackers.has('mint_b'), true);
  } finally {
    for (const timer of timers) if (!timer.cleared) globalThis.clearInterval(timer);
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('focused research poller backs off after missing stats and resumes after cooldown', async () => {
  const scratch = process.env.TMPDIR || os.tmpdir();
  const dir = fs.mkdtempSync(path.join(scratch, 'bundler-backoff-'));
  const engine = new MultiScenarioDryRunEngine(dir);
  let now = 1_000_000;
  let calls = 0;
  const originalNow = Date.now;
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  const timers = [];
  Date.now = () => now;
  globalThis.setInterval = (fn, delay) => {
    const timer = {fn, delay, cleared: false, unref() {}};
    timers.push(timer);
    return timer;
  };
  globalThis.clearInterval = timer => { timer.cleared = true; };
  engine.queryGmgnTokenStatRaw = async () => { calls++; return null; };

  try {
    engine.setResearchFocus('mint_backoff', 'BACKOFF');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1);
    await timers[0].fn();
    assert.equal(calls, 1, 'skip requests during the first failure cooldown');
    now += 10_000;
    await timers[0].fn();
    assert.equal(calls, 2, 'resume polling after the cooldown');
  } finally {
    engine.stopResearchFocus();
    Date.now = originalNow;
    globalThis.setInterval = originalSetInterval;
    globalThis.clearInterval = originalClearInterval;
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
