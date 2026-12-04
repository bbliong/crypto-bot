import fs from 'node:fs';
import { createExitResearchSimulator } from './research-flash-exit-core.mjs';

const [input, output] = process.argv.slice(2);
const dataset = JSON.parse(fs.readFileSync(input));
const engine = createExitResearchSimulator(dataset.items);
const tp = Array.from({ length: 38 }, (_, i) => 15 + i * 5);
const sl = Array.from({ length: 17 }, (_, i) => -10 - i * 2.5);
const trail = [[0, 0]];
for (let trigger = 10; trigger <= 150; trigger += 10) {
  for (let distance = 5; distance <= 60 && distance < trigger; distance += 5) trail.push([trigger, distance]);
}
const hold = [30, 45, 60, 75, 90, 105, 120, 150, 180, 210, 240, 270, 300, 360, 420, 450, 480, 540, 600];
const offset = [20, 40, 80];
const eligible = dataset.items.map((item, i) => item.comparable ? i : -1).filter(i => i >= 0);
const train = new Set(eligible.slice(0, Math.floor(eligible.length * 0.7)));
const origin = dataset.items[0].trade.entryTime;
const lines = [dataset.items.length, `${tp.length} ${sl.length} ${trail.length} ${hold.length} ${offset.length}`,
  tp.join(' '), sl.join(' '), trail.flat().join(' '), hold.join(' '), offset.join(' ')];
const missing = [1e20, 0, 0, 5];
function event(item, point, reason) {
  if (!point) return missing;
  const result = engine.fill(item, point.sec);
  return [point.sec, result[0], result[1], result[2] >= 4 ? result[2] : reason];
}
const baseline = dataset.currentPolicy;
const base = { tp: baseline.tpPercent, sl: baseline.stopLossPercent, tr: baseline.trailingTriggerPercent,
  dist: baseline.trailingDistancePercent, h: baseline.hardTimeoutSeconds, cap: baseline.maxPoolAgeSeconds };
for (const [i, item] of dataset.items.entries()) {
  const trade = item.trade;
  const signals = item.signals ?? item.points;
  lines.push([(trade.entryTime - origin) / 1000, (trade.exitTime - origin) / 1000,
    trade.pnlPercent, engine.fee(i, 0), engine.fee(i, -100), Number(item.comparable), Number(train.has(i)),
    item.readyAtMs == null ? 1e20 : (item.readyAtMs - origin) / 1000].join(' '));
  const events = [];
  for (const target of tp) events.push(event(item, signals.find(p => p.pnl >= target), 0));
  for (const stop of sl) events.push(event(item, signals.find(p => p.pnl <= stop), 1));
  for (const [trigger, distance] of trail) {
    let peak = 0;
    const hit = trigger ? signals.find(p => {
      peak = Math.max(peak, p.pnl);
      return peak >= trigger && peak - p.pnl >= distance;
    }) : null;
    events.push(event(item, hit, 2));
  }
  for (const h of hold) for (const pad of offset) for (const postRug of [false, true]) {
    const deadline = Math.max(0, Math.min(h, item.firstSymbol ? 90 : Infinity,
      postRug ? 60 : Infinity, h + pad - item.poolAgeAtEntrySec));
    events.push(event(item, { sec: deadline }, 3));
  }
  events.push(item.rugSec == null ? missing : [item.rugSec, -100, item.rugSec, 4]);
  for (const postRug of [false, true]) {
    const result = engine.sim(item, base, postRug);
    events.push([result[1], ...result]);
  }
  lines.push(events.map(e => e.join(' ')).join('\n'));
}
const reviews = [];
let bucket;
for (const [i, item] of dataset.items.entries()) {
  if (!item.comparable) continue;
  const currentBucket = Math.floor(item.trade.entryTime / 900000);
  if (currentBucket === bucket) continue;
  bucket = currentBucket;
  const mature = eligible.filter(j => j < i && dataset.items[j].readyAtMs <= item.trade.entryTime);
  const recent = mature.filter(j => dataset.items[j].trade.entryTime >= item.trade.entryTime - 7200000);
  const fit = (recent.length ? recent : mature).slice(-6);
  if (fit.length) reviews.push({ at: i, fit, fallback: !recent.length });
}
lines.push(reviews.length);
for (const review of reviews) lines.push([review.at, review.fit.length, ...review.fit].join(' '));
fs.writeFileSync(output, lines.join('\n') + '\n');
fs.writeFileSync(output + '.json', JSON.stringify({ tp, sl, trail, hold, offset, base, origin, reviews,
  train: train.size, test: eligible.length - train.size }, null, 2));
const count = tp.reduce((sum, target) => sum + trail.filter(([trigger]) => trigger < target).length, 0)
  * sl.length * hold.length * offset.length;
console.log(JSON.stringify({ configurations: count, histories: dataset.items.length, train: train.size,
  test: eligible.length - train.size, causalReviews: reviews.length }));
