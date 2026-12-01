#!/usr/bin/env node
// Read-only reproduction of omitted terminal rug events in the adaptive evaluator.
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';

const [sourcePath, paperSnapshotPath, outputPath] = process.argv.slice(2);
if (!sourcePath || !paperSnapshotPath || !outputPath) {
  throw new Error('Usage: node audit-adaptive-rug-terminal.mjs <helper-source> <paper-snapshot.json> <output.json>');
}
const source = fs.readFileSync(sourcePath, 'utf8');
const start = source.indexOf('function buildFullTradeTimeline(');
const end = source.indexOf('function computeRollingBacktest(', start);
if (start < 0 || end < 0) throw new Error('Expected evaluator functions were not found');
const context = {};
vm.createContext(context);
vm.runInContext(source.slice(start, end)
  + '\nglobalThis.api={buildFullTradeTimeline,simulatePolicyOnTrades};', context);
const snapshot = JSON.parse(fs.readFileSync(paperSnapshotPath, 'utf8'));
const rugs = snapshot.trades.filter(t => t.laneId === 'lane5' && t.pnlPercent <= -99);
// A diagnostic policy that waits through all eight observed rug events. This
// demonstrates the missing terminal event, not the exact policy used live.
const cfg = { tp: 120, trailTrig: 0, trailDist: 0, maxHold: 450, maxPoolAge: 600, sl: -25 };
const rows = rugs.map(trade => {
  const timeline = context.api.buildFullTradeTimeline(trade, []);
  const item = { trade, ...timeline };
  const current = context.api.simulatePolicyOnTrades([item], cfg);
  const terminal = { sec: trade.elapsedSeconds, pnlPct: trade.pnlPercent };
  const reference = { ...item, snaps: [...timeline.snaps.filter(s => s.sec < terminal.sec), terminal] };
  const withTerminal = context.api.simulatePolicyOnTrades([reference], cfg);
  if (withTerminal.sumPct !== -100) throw new Error(`Terminal event reference failed for ${trade.mint}`);
  return { mint: trade.mint, symbol: trade.symbol, actualPnl: trade.pnlPercent,
    elapsedSeconds: trade.elapsedSeconds, lastSnapshot: timeline.snaps.at(-1),
    recordedRugSec: timeline.rugSec, currentEvaluatorPct: current.sumPct,
    evaluatorWithTerminalEventPct: withTerminal.sumPct };
});
if (rows.length !== 8) throw new Error(`Expected eight rug cases, received ${rows.length}`);
const report = { sourcePath,
  sourceSha256: crypto.createHash('sha256').update(source).digest('hex'),
  configuration: cfg, rows,
  note: 'Production helper is read, never changed. Reference adds the known terminal -100% event. Current evaluator stores rugSec but does not use it in policy simulation.' };
fs.writeFileSync(outputPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify(rows.map(r => ({ mint: r.mint.slice(0, 8), actual: r.actualPnl,
  currentEvaluator: r.currentEvaluatorPct, withTerminalEvent: r.evaluatorWithTerminalEventPct })), null, 2));
