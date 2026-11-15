import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {MultiScenarioDryRunEngine} from '../src/multi-scenario-dryrun-engine.ts';
import {WalletFollowerRunner} from '../scripts/run-wallet-follower.ts';
import * as paper from '../src/ap-paper-execution.ts';

function setup(second) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ap-net10-runner-'));
  const e=new MultiScenarioDryRunEngine(dir), s=e.scenarios.s14, calls=[], audit=[];
  const r=Object.create(WalletFollowerRunner.prototype);
  r.multiDryRunEngine=e; r.dataDir=dir; r.solPriceUsd=100;
  r.apPaperDependencies={buy:async (req)=>{calls.push({...req}); return calls.length===1 ?
    {ok:true,resolvedPairAddress:'BiggestPool',routeData:{quote:{inAmount:'50000000',outAmount:'500000000000',outDecimals:6}}}:second();},
    sell:async()=>{throw Error('unexpected sell')},sleep:async()=>{},audit:x=>audit.push(x)};
  let action;
  e.onTradeAction=(...a)=>{action=a};
  const signal={mint:'Offline',symbol:'FX',tokenName:'FX',priceUsd:.00001,remainingHolding:70e6,solAmount:30,usdAmount:2700,pairAddress:'FixturePair'};
  e.processScenarioBuy(s,signal,true,2700,Date.now(),'fixture',{maxTokenExposure:5,getStake:()=>5,allowReEntryCycle:true});
  return {r,e,s,calls,audit,action};
}

test('actual runner paper path quotes reserved $5 twice, selects and audits probe 2 without real wallet calls',async()=>{
  const f=setup(()=>({ok:true,routeData:{quote:{inAmount:'50000000',outAmount:'500000000000',outDecimals:6}}}));
  await f.r.executeApPaperAction(...f.action);
  assert.deepEqual(f.calls.map(x=>x.stakeUsd),[5,5]);
  assert.equal(f.s.openPositions[0].tokens,500000);
  assert.deepEqual(f.audit.map(x=>x.probe),[1,2]);
  assert.equal(f.audit[1].selected,true);
  assert.equal(f.audit[1].quote.outAmount,'500000000000');
  assert.equal(f.calls[0].pairAddress,undefined,'first route lookup must resolve biggest_pool, not whale pair');
  assert.equal(f.calls[0].sourcePairAddress,'FixturePair');
  assert.equal(f.calls[1].pairAddress,'BiggestPool','second probe must stay on the selected biggest pool');
  assert.equal(f.s.openPositions[0].pairAddress,'BiggestPool','paper position must retain the actual quote pool for exits');
  assert.equal(f.audit[1].selectedPairAddress,'BiggestPool');
});

test('default runner AP path resolves biggest_pool instead of whale pair and pins it for both probes',async()=>{
  const f=setup(()=>({ok:false,error:'unexpected third quote'}));
  f.r.apPaperDependencies=undefined;
  const oldFetch=globalThis.fetch, urls=[];
  globalThis.fetch=async(input)=>{
    const url=String(input); urls.push(url);
    if(url.includes('/api/v1/token_info/sol/'))
      return {status:200,json:async()=>({code:0,data:{biggest_pool_address:'ProviderBiggestPool'}})};
    const params=new URL(url,'https://local.invalid').searchParams;
    return {status:200,json:async()=>({code:0,data:{amount_in_usd:5,amount_out_usd:5,token_in_price:100,exchange:'test',
      quote:{inAmount:params.get('in_amount'),outAmount:'500000000000',inDecimals:9,outDecimals:6}}})};
  };
  f.r.page={isClosed:()=>false,evaluate:(fn,args)=>fn(args)};
  try{
    await f.r.executeApPaperAction(...f.action);
    assert.equal(urls.length,3,'one token-info lookup plus two route probes');
    assert.match(urls[1],/pair_address=ProviderBiggestPool/);
    assert.match(urls[2],/pair_address=ProviderBiggestPool/);
    assert.equal(f.s.openPositions[0].pairAddress,'ProviderBiggestPool');
    const audit=fs.readFileSync(path.join(f.r.dataDir,'ap-paper-quotes.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(audit[0].routePolicy,'BIGGEST_THEN_WHALE');
    assert.equal(audit[0].selectedPairAddress,'ProviderBiggestPool');
    assert.equal(audit[0].selectedPoolSource,'GMGN_BIGGEST_POOL');
  }finally{globalThis.fetch=oldFetch}
});

test('default AP route falls back to whale pair after biggest-pool quote failure and pins fallback for probe 2',async()=>{
  const f=setup(()=>({ok:false,error:'unexpected injected quote'}));
  f.r.apPaperDependencies=undefined;
  const oldFetch=globalThis.fetch, requests=[];
  globalThis.fetch=async(input)=>{
    const url=String(input); requests.push(url);
    if(url.includes('/api/v1/token_info/sol/'))
      return {status:200,json:async()=>({code:0,data:{biggest_pool_address:'ProviderBiggestPool'}})};
    const params=new URL(url,'https://local.invalid').searchParams;
    const pair=params.get('pair_address');
    if(pair==='ProviderBiggestPool')
      return {status:200,json:async()=>({code:40000404,msg:'little pool hit (v2)'})};
    return {status:200,json:async()=>({code:0,data:{amount_in_usd:5,amount_out_usd:5,token_in_price:100,exchange:'test',
      quote:{inAmount:params.get('in_amount'),outAmount:'500000000000',inDecimals:9,outDecimals:6}}})};
  };
  f.r.page={isClosed:()=>false,evaluate:(fn,args)=>fn(args)};
  try{
    await f.r.executeApPaperAction(...f.action);
    assert.equal(requests.length,4,'one token-info lookup, biggest probe, whale fallback, pinned probe 2');
    assert.match(requests[1],/pair_address=ProviderBiggestPool/);
    assert.match(requests[2],/pair_address=FixturePair/);
    assert.match(requests[3],/pair_address=FixturePair/);
    assert.equal(f.s.openPositions[0].pairAddress,'FixturePair');
    const audit=fs.readFileSync(path.join(f.r.dataDir,'ap-paper-quotes.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(audit.length,2);
    assert.equal(audit[0].routePolicy,'BIGGEST_THEN_WHALE');
    assert.equal(audit[0].selectedPoolSource,'WHALE_PAIR');
    assert.equal(audit[0].candidateAttempts.length,2);
    assert.equal(audit[0].candidateAttempts[0].error,'little pool hit (v2)');
    assert.equal(audit[1].selectedPoolSource,'WHALE_PAIR');
  }finally{globalThis.fetch=oldFetch}
});

for(const [name,second] of [['throw',()=>{throw Error('offline throw')}],['malformed',()=>({ok:true,routeData:{}})],
  ['numeric amount loses raw precision',()=>({ok:true,routeData:{quote:{inAmount:'50000000',outAmount:500000000000,outDecimals:6}}})],
  ['no route',()=>({ok:false,error:'NO_ROUTE'})]]) {
  test(`probe 2 ${name} fails closed and refunds reservation`,async()=>{
    const f=setup(second); await f.r.executeApPaperAction(...f.action);
    assert.equal(f.s.openPositions.length,0); assert.equal(f.s.availableCash,40); assert.equal(f.s.totalFeesPaid,0);
    assert.equal(f.audit.length,2); assert.equal(f.audit[1].selected,false);
  });
}

test('bounded AP browser SELL uses exact pair/units and AbortSignal, never wallet lookup',async()=>{
 const old=globalThis.fetch, requests=[];
 globalThis.fetch=async(url,options)=>{requests.push({url,options});return {ok:true,json:async()=>({code:0,data:{quote:{inAmount:'123',outAmount:'55'}}})}};
 try{
  const page={isClosed:()=>false,evaluate:(fn,args)=>fn(args)};
  const result=await paper.apBrowserSellQuote(page,{mint:'offline',lane:'AP1',stakeUsd:0,baseUnits:'123',decimals:9,pairAddress:'exact-pair',solUsd:100});
  assert.equal(result.ok,true);assert.equal(requests.length,1);assert.ok(requests[0].options.signal instanceof AbortSignal);
  assert.match(requests[0].url,/in_amount=123/);assert.match(requests[0].url,/pair_address=exact-pair/);
 }finally{globalThis.fetch=old}
});
