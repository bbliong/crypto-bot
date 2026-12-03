import{test}from'node:test';import assert from'node:assert/strict';import{tokenCycleReplay}from'./research-token-cycle-core.mjs';
const cfg={health:false,reentry:true,hold:30,rebuyTp:60,age:120,dip:25,bounce:10};
const item=(points,rugSec=null)=>({points:points.map(([sec,pnl])=>({sec,pnl})),rugSec,poolAgeAtEntrySec:0,firstSymbol:false,trade:{stakeUsd:.5,stakeSol:.005}});
const wave=()=>item(Array.from({length:65},(_,i)=>{const phase=i%10;return[i*10,phase<3?20:phase<6?-20:phase<8?0:30]}));
test('flat prices do not create new dip/rebound entries',()=>{const x=item(Array.from({length:65},(_,i)=>[i*10,0]));assert.equal(tokenCycleReplay(x,cfg).fills.length,1)});
test('observed failure prevents any later entry',()=>{const x=item(Array.from({length:10},(_,i)=>[i*10,0]),100);const r=tokenCycleReplay(x,{...cfg,hold:270});assert.equal(r.fills.length,1);assert.equal(r.fills[0].reason,'NO_ROUTE')});
test('reentries observe age, cooldown, next-quote fill, and a maximum of two new orders',()=>{const r=tokenCycleReplay(wave(),cfg);assert.ok(r.fills.some(f=>f.rebuy));assert.ok(r.fills.length<=3);for(let i=1;i<r.fills.length;i++){const f=r.fills[i];assert.ok(f.entrySec>=120);assert.ok(f.entrySec>=r.fills[i-1].exitSec+60);assert.ok(f.entrySec>f.entrySignalSec)}});
test('absence of an executable next quote is unsupported',()=>{const r=tokenCycleReplay(item([[0,0],[100,10]]),{...cfg,reentry:false});assert.equal(r.unsupported,true);assert.equal(r.fills.length,0)});
test('health exit can trigger a structural break while the position remains profitable',()=>{const x=item([[0,0],[10,50],[20,50],[30,40],[40,30],[50,25],[60,20]]);const r=tokenCycleReplay(x,{...cfg,health:true,reentry:false,hold:270});assert.equal(r.fills[0].reason,'STRUCTURE_BREAK');assert.ok(r.fills[0].pnlPct>0)});
test('a live quote cannot disable the hard loss floor',()=>{const x=item([[0,0],[10,-50],[20,-50]]);const r=tokenCycleReplay(x,{...cfg,health:true,reentry:false,hold:270});assert.equal(r.fills[0].reason,'HARD_SL');assert.ok(r.fills[0].pnlPct<-40)});
test('later price changes do not change earlier completed orders',()=>{const x=wave(),y={...x,points:x.points.map(q=>q.sec>=400?{...q,pnl:q.pnl+500}:q)};const a=tokenCycleReplay(x,cfg).fills.filter(f=>f.exitSec<400),b=tokenCycleReplay(y,cfg).fills.filter(f=>f.exitSec<400);assert.deepEqual(a,b)});

test('one reentry keeps the first two orders identical to the two-reentry replay',()=>{const a=tokenCycleReplay(wave(),{...cfg,maxRebuys:1}),b=tokenCycleReplay(wave(),{...cfg,maxRebuys:2});assert.ok(a.fills.length<=2);assert.ok(a.fills.some(f=>f.rebuy));assert.deepEqual(a.fills,b.fills.slice(0,a.fills.length))});
test('zero reentries disables additional orders even when the setup qualifies',()=>{assert.equal(tokenCycleReplay(wave(),{...cfg,maxRebuys:0}).fills.length,1)});
test('negative or fractional reentry limits are rejected',()=>{for(const n of[-1,.5])assert.throws(()=>tokenCycleReplay(wave(),{...cfg,maxRebuys:n}),/nonnegative integer/)});
