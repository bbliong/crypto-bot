import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assignEntryGuard, emptyGuardState, observeGuardExit, effectiveHoldSeconds, bootstrapGuardState, AdaptiveGuardStore } from '../scripts/flash-adaptive-guards.mjs';
import { atomicJson, FlashMetadataStore } from '../scripts/flash-metadata.mjs';
const cfg={enabled:true,firstSymbolSeconds:90,postRugSeconds:60};
test('first normalized symbol, single next-entry consumption and repeat rugs',()=>{
 const s=emptyGuardState();const a=assignEntryGuard(s,{mint:'a',symbol:' GPU ',entryTime:1},cfg);
 assert.equal(a.capSeconds,90);
 observeGuardExit(s,{mint:'a',symbol:'GPU',exitTime:2,pnlPercent:-100});
 const b=assignEntryGuard(s,{mint:'b',symbol:'gpu',entryTime:3},cfg);
 assert.equal(b.firstSymbol,false);assert.equal(b.capSeconds,60);
 assert.equal(effectiveHoldSeconds(40,b),40);assert.equal(effectiveHoldSeconds(450,b),60);
 const c=assignEntryGuard(s,{mint:'c',symbol:'GPU',entryTime:4},cfg);assert.equal(c.capSeconds,null);
 observeGuardExit(s,{mint:'b',symbol:'GPU',exitTime:5,pnlPercent:-100});
 assert.equal(assignEntryGuard(s,{mint:'d',symbol:'NEW',entryTime:6},cfg).capSeconds,60);
});
test('unknown symbols never merge and wins or shadows do not arm',()=>{
 const s=emptyGuardState();for(const mint of ['a','b']) assert.equal(assignEntryGuard(s,{mint,symbol:'SYNDICATE',entryTime:1},cfg).firstSymbol,true);
 observeGuardExit(s,{mint:'a',exitTime:2,pnlPercent:10,exitReason:'EMERGENCY_LP_REMOVE'});assert.equal(s.pendingPostRug,null);
});
test('every reentry ordinal ignores first-symbol caps but still consumes a pending post-rug cap', () => {
 for (const symbol of ['QSCRIBE', 'SYNDICATE']) for (const entryClass of ['REENTRY_1', 'REENTRY_2']) {
  const state = emptyGuardState();
  const trade = { mint: 'QSCRIBE_MINT', symbol, entryClass, entryTime: 1000 };
  const first = assignEntryGuard(state, trade, cfg);
  assert.equal(first.firstSymbol, false);
  assert.equal(first.postRug, false);
  assert.equal(first.capSeconds, null);
  assert.equal(effectiveHoldSeconds(240, first), 240);
  observeGuardExit(state, { mint: 'OTHER_RUG', pnlPercent: -100, exitTime: 2000 });
  const trigger = structuredClone(state.pendingPostRug);
  const afterRug = assignEntryGuard(state, { ...trade, entryTime: 70_000 }, cfg);
  assert.equal(afterRug.firstSymbol, false);
  assert.equal(afterRug.postRug, true);
  assert.deepEqual(afterRug.trigger, trigger);
  assert.equal(afterRug.capSeconds, 60);
  assert.equal(effectiveHoldSeconds(240, afterRug), 60);
  assert.equal(state.pendingPostRug, null);
 }
});
test('restart preserves seen symbols and pending trigger',()=>{
 const dir=mkdtempSync(join(tmpdir(),'guards-'));
 try {atomicJson(join(dir,'adaptive-guard-config.json'),cfg);
 let store=new AdaptiveGuardStore(dir);store.enter({mint:'a',symbol:'X',entryTime:1});store.exit({mint:'a',symbol:'X',exitTime:2,pnlPercent:-100});
 store=new AdaptiveGuardStore(dir);assert.equal(store.enter({mint:'b',symbol:'X',entryTime:3}).capSeconds,60);
 assert.equal(new AdaptiveGuardStore(dir).state.pendingPostRug,null);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('bootstrap orders overlapping exits and entries, not trade array order',()=>{
 const s=bootstrapGuardState([{laneId:'lane5',mint:'a',symbol:'A',entryTime:1,exitTime:5,pnlPercent:-100},{laneId:'lane5',mint:'b',symbol:'B',entryTime:2,exitTime:8,pnlPercent:20}]);
 assert.equal(s.pendingPostRug.mint,'a');
});
test('GMGN metadata validates mint, caches and does not request again',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'metadata-'));let count=0;
 try {const store=new FlashMetadataStore(dir);const page={isClosed:()=>false,evaluate:async()=>{count++;return {symbol:'GPU',name:'Unit',source:'gmgn_token_info'};}};
 assert.equal((await store.resolve(page,'mint')).symbol,'GPU');assert.equal((await store.resolve(page,'mint')).symbol,'GPU');assert.equal(count,1);
 assert.equal(new FlashMetadataStore(dir).cache.mint.symbol,'GPU');
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('rolling boundary never imports a loss that closes in the future',()=>{
 const state=bootstrapGuardState([{laneId:'lane5',mint:'a',symbol:'A',entryTime:1,exitTime:10,pnlPercent:-100}],5);
 assert.equal(state.pendingPostRug,null);assert.ok(state.seenSymbols.a);
});
