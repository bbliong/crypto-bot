import assert from'node:assert/strict';
import{test}from'node:test';
import fs from'node:fs';
import os from'node:os';
import path from'node:path';
import{execFileSync}from'node:child_process';
import{createExitResearchSimulator}from'./research-flash-exit-core.mjs';
const policy={tp:60,h:90,cap:130,sl:-20,tr:0,dist:0};
const item=(points,rugSec=null,entryTime=0)=>({points:points.map(([sec,pnl])=>({sec,pnl})),rugSec,firstSymbol:false,poolAgeAtEntrySec:0,trade:{mint:'M'+entryTime,symbol:'X',entryTime,exitTime:entryTime+90000,pnlPercent:0,stakeUsd:.5,stakeSol:.005}});

test('timeout uses the next observed quote without inventing a threshold fill',()=>{
 const x=item([[0,0],[88,10],[99,5]]),e=createExitResearchSimulator([x]);
 assert.deepEqual(e.sim(x,policy),[5,99,3]);
});
test('missing prices at an intended exit are unsupported, not a last-price sale',()=>{
 const x=item([[0,0],[88,10],[120,5]]),e=createExitResearchSimulator([x]);
 assert.equal(e.sim(x,policy)[2],5);
});
test('observed route failure between timeout and next quote produces a full loss',()=>{
 const x=item([[0,0],[88,10]],95),e=createExitResearchSimulator([x]);
 assert.deepEqual(e.sim(x,policy),[-100,95,4]);
});
test('execution delay cannot reuse a quote from before the signal',()=>{
 const x=item([[0,0],[10,70],[20,30]]),e=createExitResearchSimulator([x]);
 assert.deepEqual(e.sim(x,policy,false,true,2),[30,20,0]);
});
test('failure during execution delay cannot be mistaken for missing or profitable data',()=>{
 const x=item([[0,0],[10,70]],13),e=createExitResearchSimulator([x]);
 assert.deepEqual(e.sim(x,policy,false,true,5),[-100,15,4]);
});
test('a WebSocket signal uses an executable AMM fill rather than its displayed price',()=>{
 const x=item([[0,0],[10,5],[20,12]]);
 x.signals=[{sec:0,pnl:0},{sec:4,pnl:70},{sec:10,pnl:5},{sec:20,pnl:12}];
 const e=createExitResearchSimulator([x]);
 assert.deepEqual(e.sim(x,{...policy,h:20}),[5,10,0]);
 assert.deepEqual(e.sim(x,{...policy,h:20},false,true,0,0,'AMM'),[12.000000000000014,20,3]);
});
test('post-rug cap applies only after the simulated exit and is consumed once',()=>{
 const xs=[item([[0,0]],100,0),item([[0,0],[60,10],[600,20]],null,50000),item([[0,0],[60,10],[600,20]],null,150000),item([[0,0],[60,10],[600,20]],null,300000)];
 const e=createExitResearchSimulator(xs),r=e.replay(e.matrix({...policy,tp:200,h:600,cap:640}));
 assert.deepEqual([...r.guards],[0,0,1,0]);assert.deepEqual([...r.sec],[100,600,60,600]);
});
test('compound reserves simultaneous principal and closes zero-duration trades',()=>{
 const xs=[item([[0,0]])],e=createExitResearchSimulator(xs),r={pnl:Float64Array.of(0),sec:Float64Array.of(0),code:Uint8Array.of(3)};
 const c=e.compound(r,[0]);assert.equal(c.open,0);assert.equal(c.executed,1);assert.ok(Math.abs(c.finalUsd-19.935)<1e-10);
 const many=Array.from({length:40},(_,i)=>item([[0,0]],null,i));const m=createExitResearchSimulator(many);const rr={pnl:new Float64Array(40),sec:Float64Array.from(many.map(()=>600)),code:Uint8Array.from(many.map(()=>3))};const result=m.compound(rr,many.map((_,i)=>i));assert.ok(result.skipped>0);assert.equal(result.open,0);assert.ok(result.finalUsd>0);
});
test('timeline rebases shadow prices and does not declare a positive LP withdrawal dead',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'flash-full-timeline-'));
 try{
 const t={laneId:'lane5',mint:'TOKEN',symbol:'X',entryTime:100000,exitTime:110000,entryPriceUsd:100,exitPriceUsd:80,pnlPercent:-20,elapsedSeconds:10,exitReason:'STOP_LOSS',stakeUsd:.5,stakeSol:.005,priceSnapshots:[{sec:0,priceUsd:100,source:'AMM'},{sec:10,priceUsd:80,source:'AMM'}]};
 const shadow={mint:'TOKEN',poolCreatedAtMs:90000,rejectedAtMs:110000,finalizedAtMs:130000,rejectReason:'POST_EXIT_SHADOW',endReason:'LP_REMOVED',removed:true,removedAtSec:40,ammSnapshots:[{sec:30,priceUsd:120,pnlPct:999}]};
 const s={asOfMs:140000,trades:[t],shadows:[shadow],checkpoint:{watches:[]},streams:[],guardConfig:{enabled:true},policy:{},settings:{}};
 fs.writeFileSync(path.join(dir,'input.json'),JSON.stringify(s));
 execFileSync(process.execPath,[new URL('./research-flash-full-timeline.mjs',import.meta.url).pathname,path.join(dir,'input.json'),dir],{stdio:'pipe'});
 const d=JSON.parse(fs.readFileSync(path.join(dir,'dataset.json')));assert.equal(d.items[0].rugSec,null);assert.ok(Math.abs(d.recovery[0].peakAfterExit-20)<1e-9);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
