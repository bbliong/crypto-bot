import {test} from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {MultiScenarioDryRunEngine} from '../src/multi-scenario-dryrun-engine.ts';
import {AP_LANES,resolveApLane} from '../src/ap-lanes.ts';
import {isScenarioAllowedForRealOrder} from '../src/autobuy-scenario-guard.ts';
import {ApExitMonitor} from '../src/ap-exit-monitor.ts';

const NEW_LANES = [
  // Group 1: 5% TP
  {key:'s14_net5',parent:'s14',label:'AP1-5%',tp:5,grace:0},
  {key:'s14_alpha_net5',parent:'s14_alpha',label:'AP2-5%',tp:5,grace:60},
  {key:'s14_beta_net5',parent:'s14_beta',label:'AP3-5%',tp:5,grace:60},
  // Group 2: Grace 45s, 10% TP
  {key:'s14_g45_net10',parent:'s14',label:'AP1-45s-10%',tp:10,grace:45},
  {key:'s14_alpha_g45_net10',parent:'s14_alpha',label:'AP2-45s-10%',tp:10,grace:45},
  {key:'s14_beta_g45_net10',parent:'s14_beta',label:'AP3-45s-10%',tp:10,grace:45},
  // Group 3: Delay 3m (180s), 10% TP
  {key:'s14_3m_net10',parent:'s14',label:'AP1-3m-10%',tp:10,grace:180},
  {key:'s14_alpha_3m_net10',parent:'s14_alpha',label:'AP2-3m-10%',tp:10,grace:180},
  {key:'s14_beta_3m_net10',parent:'s14_beta',label:'AP3-3m-10%',tp:10,grace:180},
];

function setup(config={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ap-9-variants-'));
  if(Object.keys(config).length)fs.writeFileSync(path.join(dir,'follower-autobuy-settings.json'),JSON.stringify({enabled:false,autobuyScenario:'DRY_RUN',...config}));
  const e=new MultiScenarioDryRunEngine(dir);
  e.startBundlerResearchTracker=()=>{};e.queryGmgnTokenStatRaw=async()=>null;e.bundlerResolver=async()=>null;
  const calls=[];e.onTradeAction=(...a)=>calls.push(a);
  return {e,dir,calls};
}

function initSignal(mint='Offline', ageSec=200){
  return {action:'buy',mint,symbol:'FX',tokenName:'FX',tokenAmount:70e6,remainingHolding:70e6,
    solAmount:30,usdAmount:2700,priceUsd:.00001,pairAddress:'',timestamp:Math.floor((Date.now()-ageSec*1000)/1000),isFirstBuy:true,isOpenOrClose:true};
}

function settle(e,call){
  const [,id,sig,d]=call;const units=497500000000;
  e.syncRealBuyExecution(id,sig.mint,.00001,units/1e6,d.stakeUsd,{...d.quoteTicket,baseUnits:String(units),decimals:6});
}

test('AP only seeds trackers from explicit first-buy, not large/open-close/ground-zero fallbacks',()=>{
  const {e}=setup();
  const mint='nonfirst_seed';
  const signal={...initSignal(mint,250),isFirstBuy:false,isOpenOrClose:true,usdAmount:600,solAmount:6};
  e.observeApNet10Buy(signal,true);
  e.handleTargetBuy(signal,true);
  for(const lane of AP_LANES) assert.equal(e.scenarios[lane.key].apTrackers[mint],undefined,`${lane.key} must not seed from non-first-buy`);
});

test('persisted AP trackers whose original whale event was not first-buy cannot enter later',()=>{
  const {e}=setup();
  const mint='legacy_nonfirst_tracker';
  const signal={...initSignal(mint,250),isFirstBuy:false,isOpenOrClose:false,usdAmount:600,solAmount:6};
  for(const lane of AP_LANES){
    const tracker={mint,symbol:'FX',pairAddress:'FixturePair',exchange:'test',whaleFirstBuyAt:Date.now()-300_000,
      whaleFirstBuyUsd:600,whaleFirstBuySol:6,whalePeakHolding:70e6,whaleRemainingHolding:70e6,
      whaleInitialHolding:70e6,whaleBuysCount:1,whaleSellsCount:0,consecutiveWhaleSells:0,hasEntered:false,
      status:'OBSERVING_BUNDLER',bundlerPct:0,peakPriceUsd:.00001,lastExitAt:0,targetBuySignal:signal};
    const map=lane.net10?e.net10Trackers[lane.key]:lane.parentKey==='s14'?e.s14Trackers:lane.parentKey==='s14_alpha'?e.s14AlphaTrackers:e.s14BetaTrackers;
    map.set(mint,tracker);
  }
  e.applyApVariantBundlerRate(mint,10,.00001);
  for(const lane of AP_LANES){
    assert.equal(e.scenarios[lane.key].openPositions.some(p=>p.mint===mint),false,`${lane.key} must not open`);
    assert.equal(e.scenarios[lane.key].apTrackers[mint].status,'TERMINATED',`${lane.key} legacy tracker must be retired`);
  }
});

test('all 9 new scenarios exist, have $40 initial cash, and are strictly paper-only', ()=>{
  const {e}=setup();
  for(const l of NEW_LANES){
    const s=e.scenarios[l.key];
    assert.ok(s,`scenario ${l.key} exists`);
    assert.equal(s.initialCash,40);
    assert.equal(s.availableCash,40);
    assert.equal(s.name,l.label);
    assert.equal(s.openPositions.length,0);
    assert.equal(s.closedTrades.length,0);
    // Real autobuy deny
    assert.equal(isScenarioAllowedForRealOrder(l.key,{enabled:true,autobuyScenario:'ALL'}),false);
    assert.equal(isScenarioAllowedForRealOrder(s.id,{enabled:true,autobuyScenario:'ALL'}),false);
    assert.equal(isScenarioAllowedForRealOrder(l.label,{enabled:true,autobuyScenario:'ALL'}),false);
  }
});

test('bundler research poll updates every new AP lane and triggers eligible paper entries', async () => {
  const {e,calls}=setup();
  const signal=initSignal('mint_bundler_fanout',250);
  e.observeApNet10Buy(signal,true);
  e.queryGmgnTokenStatRaw=async()=>({top_bundler_trader_percentage:0.0625});
  e.startBundlerResearchTracker=MultiScenarioDryRunEngine.prototype.startBundlerResearchTracker.bind(e);

  e.startBundlerResearchTracker(signal.mint,signal.symbol);
  const timer=e.bundlerResearchTrackers.get(signal.mint)?.timer;
  try {
    await new Promise(resolve=>setTimeout(resolve,0));
    if(timer)clearInterval(timer);
    for(const l of NEW_LANES){
      const scenario=e.scenarios[l.key];
      assert.equal(scenario.apTrackers[signal.mint].bundlerPct,6.25,`${l.key} must receive the polled rate`);
      assert.equal(scenario.openPositions.length,1,`${l.key} should enter after its configured age and 5% gate pass`);
      assert.equal(calls.filter(call=>call[1]===scenario.id).length,1,`${l.key} must issue one paper BUY`);
    }
  } finally {
    if(timer)clearInterval(timer);
  }
});

test('grace period gating works accurately: 45s for g45, 60s for alpha/beta 5%, and 180s for 3m', ()=> {
  for(const l of NEW_LANES){
    const {e,calls}=setup();
    const mint = `mint_${l.key}`;
    const sigYoung=initSignal(mint, Math.max(0,l.grace-5)); // 5s younger than required grace
    e.observeApNet10Buy(sigYoung,true);
    
    // Evaluate entry below required age
    if(l.parent==='s14') e.evaluateS14BundlerEntry(sigYoung.mint,5.0,.00001,l.key);
    else if(l.parent==='s14_alpha') e.evaluateS14AlphaBundlerEntry(sigYoung.mint,5.0,.00001,l.key);
    else e.evaluateS14BetaBundlerEntry(sigYoung.mint,5.0,.00001,l.key);

    if(l.grace>0){
      assert.equal(calls.length,0,`${l.label} must reject entry when token age is below ${l.grace}s`);
    }

    // Now advance tracker's age past grace period
    const tracker = e.scenarios[l.key].apTrackers[mint];
    assert.ok(tracker, `tracker for ${mint} must exist`);
    tracker.whaleFirstBuyAt = Date.now() - (l.grace + 10) * 1000;

    if(l.parent==='s14') e.evaluateS14BundlerEntry(mint,5.0,.00001,l.key);
    else if(l.parent==='s14_alpha') e.evaluateS14AlphaBundlerEntry(mint,5.0,.00001,l.key);
    else e.evaluateS14BetaBundlerEntry(mint,5.0,.00001,l.key);

    assert.equal(calls.length,1,`${l.label} must enter when token age >= ${l.grace}s`);
    assert.equal(calls[0][1],e.scenarios[l.key].id);
    assert.equal(calls[0][3].stakeUsd,5);
  }
});

test('5% TP variants exit at net +5% while 10% TP variants exit at net +10%', async ()=>{
  for(const l of NEW_LANES){
    const {e,calls}=setup();
    const sig=initSignal(`mint_exit_${l.key}`, 250);
    e.observeApNet10Buy(sig,true);
    if(l.parent==='s14') e.evaluateS14BundlerEntry(sig.mint,5.0,.00001,l.key);
    else if(l.parent==='s14_alpha') e.evaluateS14AlphaBundlerEntry(sig.mint,5.0,.00001,l.key);
    else e.evaluateS14BetaBundlerEntry(sig.mint,5.0,.00001,l.key);

    assert.equal(calls.length,1);
    settle(e,calls[0]);
    const s=e.scenarios[l.key];
    const pos=s.openPositions[0];
    assert.equal(pos.tokens,497500);

    // Test quote below target TP
    let grossBelow = l.tp === 5 ? 5.26 : 5.51; // below net +5% or +10% after 0.025 fee
    const deps={sell:async req=>({ok:true,routeData:{quote:{inAmount:req.baseUnits,outAmount:String(Math.round(grossBelow/100*1e9)),inDecimals:6,outDecimals:9}}}),audit:()=>{},buy:async()=>{},sleep:async()=>{}};
    const monitor=new ApExitMonitor(e,deps,{cooldownMs:0,maxConcurrency:6});
    await monitor.tick(100);
    assert.equal(s.closedTrades.length,0,`${l.label} stays open below net ${l.tp}%`);

    // Test quote meeting target TP
    let grossMet = l.tp === 5 ? 5.31 : 5.56;
    deps.sell = async req=>({ok:true,routeData:{quote:{inAmount:req.baseUnits,outAmount:String(Math.round(grossMet/100*1e9)),inDecimals:6,outDecimals:9}}});
    await monitor.tick(100);
    assert.equal(s.openPositions.length,0,`${l.label} exits at net ${l.tp}%`);
    assert.equal(s.closedTrades.length,1);
    assert.equal(s.closedTrades[0].exitReason,`NET_TP_${l.tp}%_FULL`);
  }
});

test('focused bundler poll updates and triggers all three AP base lanes', async () => {
  const {e,calls}=setup();
  const signal=initSignal('mint_base_ap_fanout',250);
  e.handleTargetBuy(signal,true);
  e.queryGmgnTokenStatRaw=async()=>({top_bundler_trader_percentage:0.0625});
  e.startBundlerResearchTracker=MultiScenarioDryRunEngine.prototype.startBundlerResearchTracker.bind(e);
  e.startBundlerResearchTracker(signal.mint,signal.symbol);
  const timer=e.bundlerResearchTrackers.get(signal.mint)?.timer;
  try {
    await new Promise(resolve=>setTimeout(resolve,0));
    for(const l of [
      {key:'s14',map:'s14Trackers'},
      {key:'s14_alpha',map:'s14AlphaTrackers'},
      {key:'s14_beta',map:'s14BetaTrackers'},
    ]){
      const tracker=e[l.map].get(signal.mint);
      assert.equal(tracker.bundlerPct,6.25,`${l.key} must receive the polled rate`);
      assert.equal(e.scenarios[l.key].openPositions.length,1,`${l.key} should enter when the bundler gate passes`);
      assert.equal(calls.filter(call=>call[1]===e.scenarios[l.key].id).length,1,`${l.key} must issue one paper BUY`);
    }
  } finally {
    if(timer)clearInterval(timer);
  }
});

test('AP paper lane still opens using configured stake when cash is already negative', () => {
  const {e,calls}=setup();
  const signal=initSignal('mint_negative_ap_cash',250);
  e.observeApNet10Buy(signal,true);
  const scenario=e.scenarios.s14_net5;
  scenario.availableCash=-0.01;
  e.evaluateS14BundlerEntry(signal.mint,6.25,.00001,'s14_net5');
  assert.equal(scenario.openPositions.length,1);
  assert.equal(calls.length,1);
  assert.equal(calls[0][3].stakeUsd,5);
  assert.ok(scenario.availableCash < -0.01,'paper cash is allowed to continue below zero');
});
