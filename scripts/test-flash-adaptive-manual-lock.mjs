import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('manual lock protects both CLI writers and leaves policy and history byte-identical', t => {
  const root = mkdtempSync(join(tmpdir(), 'adaptive-manual-lock-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = join(root, 'scripts');
  const data = join(root, 'data', 'follower-flash');
  mkdirSync(scripts);
  mkdirSync(data, { recursive: true });
  const helper = join(scripts, 'adaptive-lane-helper.mjs');
  copyFileSync(new URL('./adaptive-lane-helper.mjs', import.meta.url), helper);
  for (const name of ['solana-rpc-config', 'flash-adaptive-simulation', 'flash-adaptive-guards', 'flash-adaptive-history']) {
    symlinkSync(new URL('./' + name + '.mjs', import.meta.url), join(scripts, name + '.mjs'));
  }
  const policy = join(data, 'flash-adaptive-policy.json');
  const history = join(data, 'adaptive-policy-history.jsonl');
  const lock = join(data, 'adaptive-manual-lock.json');
  writeFileSync(policy, '{"regime":"ORIGINAL"}\n');
  writeFileSync(history, '{}\n');
  const invoke = (...args) => spawnSync(process.execPath, [helper, ...args], { encoding: 'utf8' });
  for (const contents of ['{"locked":true}', '{']) {
    writeFileSync(lock, contents);
    for (const cmd of ['apply', 'auto-promote']) {
      const result = invoke(cmd);
      assert.equal(result.status, 2, result.stderr);
      assert.match(result.stderr, new RegExp('ADAPTIVE MANUAL LOCK.*' + cmd));
      assert.equal(readFileSync(policy, 'utf8'), '{"regime":"ORIGINAL"}\n');
      assert.equal(readFileSync(history, 'utf8'), '{}\n');
    }
  }
  writeFileSync(lock, '{"locked":true}');
  const invalid = invoke('apply', 'invalid JSON');
  assert.equal(invalid.status, 2);
  assert.match(invalid.stderr, /ADAPTIVE MANUAL LOCK.*apply/);
  const withoutWrites = () => assert.match(invoke('auto-promote').stderr, /Insufficient clean trades/);
  rmSync(lock);
  withoutWrites();
  writeFileSync(lock, '{"locked":false}');
  withoutWrites();
});
