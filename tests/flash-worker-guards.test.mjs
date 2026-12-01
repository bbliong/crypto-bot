import test from 'node:test';
import assert from 'node:assert/strict';
import {FlashSyndicateRunner} from '../scripts/run-flash-syndicate.ts';
test('worker applies first and post-rug cap to active and detached WS positions',()=>{
 const fake=Object.create(FlashSyndicateRunner.prototype);
 Object.assign(fake,{lanes:{lane5:{lastTickLogAt:Date.now()}},logActivity(){}});
 const pos={laneId:'lane5',entryTime:Date.now()-61000,entryPriceUsd:1,stakeUsd:.5,stakeSol:.01,peakPriceUsd:1,peakPnlPercent:0,adaptiveGuard:{enabled:true,postRug:true,capSeconds:60}};
 assert.equal(fake.evaluatePositionExitTick(pos,1,Date.now(),false),'POST_RUG_CAP_60S');
 pos.entryTime=Date.now()-91000;pos.adaptiveGuard={enabled:true,firstSymbol:true,capSeconds:90};
 assert.equal(fake.evaluatePositionExitTick(pos,1,Date.now(),true),'FIRST_SYMBOL_CAP_90S');
});
test('timer cap is independent of WS ticks and overrides shakeout wait',()=>{
 const fake=Object.create(FlashSyndicateRunner.prototype);let callback;const calls=[];
 const active={laneId:'lane5',entryTime:Date.now()-61000,entryPriceUsd:1,currentPriceUsd:1,shakeoutWatchStartMs:Date.now(),adaptiveGuard:{enabled:true,postRug:true,capSeconds:60}};
 const detached={...active,mint:'detached'};
 Object.assign(fake,{lanes:{lane5:{id:'lane5',openPosition:active}},detachedPositions:[detached],closingLanes:new Set(),closingDetachedKeys:new Set(),adaptivePolicy:{maxPoolAgeSeconds:280},closeLanePosition:(...args)=>calls.push(args),closeDetachedPosition:(...args)=>calls.push(args)});
 const original=global.setInterval;global.setInterval=fn=>{callback=fn;return 1;};
 try{fake.startPositionMonitoring();callback();assert.equal(calls.length,2);assert.equal(calls[0][1],'POST_RUG_CAP_60S');assert.equal(calls[1][1],'POST_RUG_CAP_60S');}finally{global.setInterval=original;}
});
