import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

test('dashboard preserves distinct policy records and attaches historical rules only to Adaptive trades', { timeout: 15000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'flash-dashboard-policy-'));
  let child;
  try {
    const data = join(dir, 'data/follower-flash');
    mkdirSync(data, { recursive: true });
    const initial = { updatedAtMs: 1000, tpPercent: 22 };
    const later = { updatedAtMs: 3000, tpPercent: 160 };
    const future = { updatedAtMs: 6000, tpPercent: 999 };
    const trade = { laneId: 'lane5', mint: 'fixture', entryTime: 2000, exitTime: 5000 };
    writeFileSync(join(data, 'adaptive-policy-history.jsonl'), [initial, later, future].map(JSON.stringify).join('\n'));
    writeFileSync(join(data, 'flash-adaptive-policy.json'), JSON.stringify(future));
    writeFileSync(join(data, 'trades.jsonl'), [trade, { ...trade, laneId: 'lane1' }].map(JSON.stringify).join('\n'));
    const probe = createServer();
    probe.listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    child = spawn(process.execPath, [fileURLToPath(new URL('../scripts/serve-flash-syndicate-dashboard.mjs', import.meta.url))], {
      cwd: dir, env: { ...process.env, FLASH_DASHBOARD_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    await Promise.race([
      once(child.stdout, 'data'),
      once(child, 'exit').then(([code]) => { throw Error('Dashboard exited: ' + code); }),
    ]);
    const response = await fetch('http://127.0.0.1:' + port + '/api/state');
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.adaptiveHistory.length, 3);
    const adaptive = body.trades.find(t => t.laneId === 'lane5');
    assert.equal(adaptive.adaptivePolicyAudit.entry.policy.tpPercent, 22);
    assert.equal(adaptive.adaptivePolicyAudit.exit.policy.tpPercent, 160);
    assert.equal(adaptive.adaptivePolicyAudit.changes.length, 1);
    assert.equal(body.trades.find(t => t.laneId === 'lane1').adaptivePolicyAudit, undefined);
  } finally {
    if (child && child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
