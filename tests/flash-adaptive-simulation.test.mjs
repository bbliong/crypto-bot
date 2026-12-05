import test from 'node:test';
import assert from 'node:assert/strict';
import {buildFullTradeTimeline,simulatePolicyOnTrades} from '../scripts/flash-adaptive-simulation.mjs';
import { DEV_HOLDING_BAND_DEFAULTS, classifyDevHoldingBand } from '../scripts/flash-dev-holding-band.mjs';
const cfg={tp:240,sl:-25,maxHold:450,maxPoolAge:500,trailTrig:0,trailDist:0,guardConfig:{enabled:true,firstSymbolSeconds:90,postRugSeconds:60}};
const make=(mint,symbol,entryTime,elapsedSeconds,pnlPercent,priceSnapshots)=>{const trade={laneId:'lane5',mint,symbol,entryTime,exitTime:entryTime+elapsedSeconds*1000,elapsedSeconds,pnlPercent,exitReason:pnlPercent<=-99?'RUGPULL':'TIMEOUT',priceSnapshots};return {trade,...buildFullTradeTimeline(trade,[])};};
test('actual rug terminal is retained instead of last positive mark',()=>{
 const item=make('a','A',0,22,-100,[{sec:0,pnlPct:0},{sec:20,pnlPct:45}]);
 assert.deepEqual(item.snaps.at(-1),{sec:22,pnlPct:-100});
 assert.equal(simulatePolicyOnTrades([item],cfg).rugs,1);
});
test('90s prevents first rug and does not arm the next trade',()=>{
 const a=make('a','A',0,130,-100,[{sec:0,pnlPct:0},{sec:60,pnlPct:5},{sec:90,pnlPct:10}]);
 const b=make('b','B',200000,130,-100,[{sec:0,pnlPct:0},{sec:60,pnlPct:3},{sec:90,pnlPct:12}]);
 const r=simulatePolicyOnTrades([a,b],cfg);assert.equal(r.valid,true);assert.equal(r.rugs,0);assert.equal(r.exits[1].guard.postRug,false);
});
test('post rug uses 60s and remains rearmed when a rug happens at 22s',()=>{
 const a=make('a','A',0,20,-100,[{sec:0,pnlPct:0}]);
 const b=make('b','B',30000,22,-100,[{sec:0,pnlPct:0}]);
 const c=make('c','C',100000,130,-100,[{sec:0,pnlPct:0},{sec:60,pnlPct:15},{sec:90,pnlPct:20}]);
 const r=simulatePolicyOnTrades([a,b,c],cfg);assert.equal(r.rugs,2);assert.equal(r.exits[2].sec,60);assert.equal(r.exits[2].guard.trigger.mint,'b');
});
test('missing exit quotes invalidate candidate, and pool-age cap is respected',()=>{
 const item=make('a','A',0,130,-100,[{sec:0,pnlPct:0},{sec:80,pnlPct:20}]);
 assert.equal(simulatePolicyOnTrades([item],cfg).valid,false);
 item.poolAgeAtEntrySec=450;item.snaps.splice(1,0,{sec:50,pnlPct:12});
 assert.equal(simulatePolicyOnTrades([item],cfg).exits[0].sec,50);
});

test('backtest keeps the recorded band cap while normal trades retain their policy/guard timeout', () => {
 const snaps = [{ sec: 0, pnlPct: 0 }, { sec: 45, pnlPct: 5 }, { sec: 60, pnlPct: 10 }, { sec: 90, pnlPct: 30 }];
 const band = make('band', 'BAND', 0, 130, -100, snaps);
 band.trade.devHoldingBand = classifyDevHoldingBand(61.4, DEV_HOLDING_BAND_DEFAULTS);
 band.trade.entryClass = 'DEV_HOLDING_BAND';
 const normal = make('normal', 'NORMAL', 200_000, 130, -100, snaps);
 const result = simulatePolicyOnTrades([band, normal], cfg);
 assert.equal(result.valid, true);
 assert.deepEqual(result.exits.map(exit => exit.sec), [60, 90]);
 assert.equal(result.sumPct, 40); // Existing equal-weight sample remains equal-weight.
 assert.equal(simulatePolicyOnTrades([band], { ...cfg, maxHold: 45 }).exits[0].sec, 45);
});
