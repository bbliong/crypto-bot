import{test}from'node:test';
import assert from'node:assert/strict';
import{selectAdaptiveHistory}from'./flash-adaptive-history.mjs';
const NOW=1_800_000_000_000,HOUR=3_600_000;
const trade=(mint,hoursAgo,extra={})=>({laneId:'lane5',mint,entryTime:NOW-hoursAgo*HOUR,exitTime:NOW-hoursAgo*HOUR+1000,...extra});
const pick=rows=>selectAdaptiveHistory(rows,{nowMs:NOW});
test('busy two-hour window uses only the six newest unique tokens',()=>{
 const r=pick(Array.from({length:10},(_,i)=>trade('T'+i,1.9-i*.1)));
 assert.equal(r.selected.length,6);assert.equal(r.historySelection.eligibleInWindow,10);
 assert.deepEqual(r.selected.map(t=>t.mint),['T4','T5','T6','T7','T8','T9']);assert.equal(r.historySelection.fallbackUsed,false);
});
test('three recent tokens stay three even when older history is available',()=>{
 const r=pick([trade('old',3),trade('a',1.9),trade('b',1),trade('c',.1)]);
 assert.deepEqual(r.selected.map(t=>t.mint),['a','b','c']);assert.equal(r.historySelection.fallbackUsed,false);
});
test('idle fallback uses the last six historical tokens',()=>{
 const r=pick(Array.from({length:9},(_,i)=>trade('T'+i,20-i)));
 assert.deepEqual(r.selected.map(t=>t.mint),['T3','T4','T5','T6','T7','T8']);assert.equal(r.historySelection.mode,'LAST_SIX_AFTER_IDLE');
});
test('fallback can use fewer than six without inventing history',()=>{
 assert.equal(pick([trade('a',20),trade('b',10)]).selected.length,2);
 const r=pick([]);assert.equal(r.selected.length,0);assert.equal(r.historySelection.mode,'NO_HISTORY');
});
test('duplicate executions of the same token count once and use the latest valid entry',()=>{
 const r=pick([trade('a',1.8),trade('a',.5),trade('b',1)]);
 assert.equal(r.selected.length,2);assert.equal(r.selected[1].entryTime,NOW-.5*HOUR);
});
test('entry time controls the window, not a recent exit of an old token',()=>{
 const r=pick([trade('old',5,{exitTime:NOW-1000}),trade('new',1)]);
 assert.deepEqual(r.selected.map(t=>t.mint),['new']);
});
test('window includes its boundary, and excludes unfinished, future, or other-lane trades',()=>{
 const r=pick([trade('edge',2),trade('wronglane',.2,{laneId:'lane1'}),trade('future',-1),trade('open',.1,{exitTime:NOW+1})]);
 assert.deepEqual(r.selected.map(t=>t.mint),['edge']);
});
test('eligibility filters bad input without modifying source or returning stale fillers',()=>{
 const rows=[trade('old',3),trade('bad',.3,{bad:true}),trade('good',.2)];const frozen=JSON.stringify(rows);
 const r=selectAdaptiveHistory(rows,{nowMs:NOW,eligible:t=>!t.bad});assert.deepEqual(r.selected.map(t=>t.mint),['good']);assert.equal(JSON.stringify(rows),frozen);
});
