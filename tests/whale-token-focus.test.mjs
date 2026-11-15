import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {WhaleTokenFocus, mergeFocusedMints} from '../src/whale-token-focus.ts';
import {WalletFollowerRunner} from '../scripts/run-wallet-follower.js';

test('whale focus changes only when a first buy opens a different mint', () => {
  const focus = new WhaleTokenFocus();
  assert.equal(focus.observeBuy('bill-mint', true), true);
  assert.equal(focus.getMint(), 'bill-mint');
  assert.equal(focus.observeBuy('bill-mint', false), false);
  assert.equal(focus.observeBuy('other-mint', false), false);
  assert.equal(focus.getMint(), 'bill-mint');
  assert.equal(focus.observeBuy('other-mint', true), true);
  assert.equal(focus.getMint(), 'other-mint');
});

test('focused whale mint stays subscribed without an open scenario position', () => {
  assert.deepEqual(mergeFocusedMints([], 'bill-mint'), ['bill-mint']);
  assert.deepEqual(mergeFocusedMints(['scenario-mint', 'bill-mint'], 'bill-mint'), ['scenario-mint', 'bill-mint']);
  assert.deepEqual(mergeFocusedMints(['scenario-mint'], 'new-focus'), ['scenario-mint', 'new-focus']);
});

test('runner restores the last saved research mint after a service restart', async () => {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'whale-focus-'));
  const archivePath = path.join(dir, 'research-bundler-timeseries.jsonl');
  fs.writeFileSync(archivePath, [
    JSON.stringify({mint: 'old-mint', symbol: 'OLD', timestamp: 1}),
    JSON.stringify({mint: 'bill-mint', symbol: 'BILL', timestamp: 2}),
    '',
  ].join('\n'));
  const runner = Object.create(WalletFollowerRunner.prototype);
  const focused = [];
  const subscribed = [];
  runner.dataDir = dir;
  runner.whaleTokenFocus = new WhaleTokenFocus();
  runner.multiDryRunEngine = {setResearchFocus: (mint, symbol) => focused.push({mint, symbol})};
  runner.ensureTokenSubscribed = async mint => subscribed.push(mint);
  try {
    await runner.restoreWhaleTokenFocus();
    assert.equal(runner.whaleTokenFocus.getMint(), 'bill-mint');
    assert.deepEqual(focused, [{mint: 'bill-mint', symbol: 'BILL'}]);
    assert.deepEqual(subscribed, ['bill-mint']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'whale-token-focus.json'), 'utf8')).mint, 'bill-mint');
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
