import type {ScenarioState} from './multi-scenario-dryrun-engine.js';

export const AP_LANES = [
  // 3 Base Control Lanes (Partial 50%/100% TP)
  {key:'s14',id:'SCENARIO_14_BUNDLER_RUNNER',label:'AP1',parentKey:'s14',net10:false,isVariant:false,tpNetPct:0,gracePeriodSec:0,aliases:['ap1','s14','sce14','scenario_14']},
  {key:'s14_alpha',id:'SCENARIO_14_ALPHA_60S_GRACE',label:'AP2',parentKey:'s14_alpha',net10:false,isVariant:false,tpNetPct:0,gracePeriodSec:60,aliases:['ap2','s14_alpha','sce14_alpha','scenario_14_alpha']},
  {key:'s14_beta',id:'SCENARIO_14_BETA_HOARDING_DEFENSE',label:'AP3',parentKey:'s14_beta',net10:false,isVariant:false,tpNetPct:0,gracePeriodSec:60,aliases:['ap3','s15','sce15','s14_beta','sce14_beta','scenario_14_beta']},

  // 3 Existing Net10 Lanes (Full Exit Net TP +10%)
  {key:'s14_net10',id:'SCENARIO_14_BUNDLER_RUNNER_NET10',label:'AP1-10%',parentKey:'s14',net10:true,isVariant:true,tpNetPct:10,gracePeriodSec:0,aliases:['ap1-10%','ap1-net10','s14_net10','sce14_net10']},
  {key:'s14_alpha_net10',id:'SCENARIO_14_ALPHA_60S_GRACE_NET10',label:'AP2-10%',parentKey:'s14_alpha',net10:true,isVariant:true,tpNetPct:10,gracePeriodSec:60,aliases:['ap2-10%','ap2-net10','s14_alpha_net10','sce14_alpha_net10']},
  {key:'s14_beta_net10',id:'SCENARIO_14_BETA_HOARDING_DEFENSE_NET10',label:'AP3-10%',parentKey:'s14_beta',net10:true,isVariant:true,tpNetPct:10,gracePeriodSec:60,aliases:['ap3-10%','ap3-net10','s14_beta_net10','sce14_beta_net10']},

  // Group 1: 3 New Net5 Lanes (Full Exit Net TP +5%)
  {key:'s14_net5',id:'SCENARIO_14_BUNDLER_RUNNER_NET5',label:'AP1-5%',parentKey:'s14',net10:true,isVariant:true,tpNetPct:5,gracePeriodSec:0,aliases:['ap1-5%','ap1-net5','s14_net5','sce14_net5']},
  {key:'s14_alpha_net5',id:'SCENARIO_14_ALPHA_60S_GRACE_NET5',label:'AP2-5%',parentKey:'s14_alpha',net10:true,isVariant:true,tpNetPct:5,gracePeriodSec:60,aliases:['ap2-5%','ap2-net5','s14_alpha_net5','sce14_alpha_net5']},
  {key:'s14_beta_net5',id:'SCENARIO_14_BETA_HOARDING_DEFENSE_NET5',label:'AP3-5%',parentKey:'s14_beta',net10:true,isVariant:true,tpNetPct:5,gracePeriodSec:60,aliases:['ap3-5%','ap3-net5','s14_beta_net5','sce14_beta_net5']},

  // Group 2: 3 New Grace 45s Lanes (Full Exit Net TP +10%)
  {key:'s14_g45_net10',id:'SCENARIO_14_BUNDLER_RUNNER_G45_NET10',label:'AP1-45s-10%',parentKey:'s14',net10:true,isVariant:true,tpNetPct:10,gracePeriodSec:45,aliases:['ap1-45s-10%','ap1-g45-net10','s14_g45_net10','sce14_g45_net10']},
  {key:'s14_alpha_g45_net10',id:'SCENARIO_14_ALPHA_45S_GRACE_NET10',label:'AP2-45s-10%',parentKey:'s14_alpha',net10:true,isVariant:true,tpNetPct:10,gracePeriodSec:45,aliases:['ap2-45s-10%','ap2-g45-net10','s14_alpha_g45_net10','sce14_alpha_g45_net10']},
  {key:'s14_beta_g45_net10',id:'SCENARIO_14_BETA_45S_HOARDING_NET10',label:'AP3-45s-10%',parentKey:'s14_beta',net10:true,isVariant:true,tpNetPct:10,gracePeriodSec:45,aliases:['ap3-45s-10%','ap3-g45-net10','s14_beta_g45_net10','sce14_beta_g45_net10']},

  // Group 3: 3 New Delay 3m Lanes (Age >= 180s, Full Exit Net TP +10%)
  {key:'s14_3m_net10',id:'SCENARIO_14_BUNDLER_RUNNER_3M_NET10',label:'AP1-3m-10%',parentKey:'s14',net10:true,isVariant:true,tpNetPct:10,gracePeriodSec:180,aliases:['ap1-3m-10%','ap1-3m-net10','s14_3m_net10','sce14_3m_net10']},
  {key:'s14_alpha_3m_net10',id:'SCENARIO_14_ALPHA_3M_GRACE_NET10',label:'AP2-3m-10%',parentKey:'s14_alpha',net10:true,isVariant:true,tpNetPct:10,gracePeriodSec:180,aliases:['ap2-3m-10%','ap2-3m-net10','s14_alpha_3m_net10','sce14_alpha_3m_net10']},
  {key:'s14_beta_3m_net10',id:'SCENARIO_14_BETA_3M_HOARDING_NET10',label:'AP3-3m-10%',parentKey:'s14_beta',net10:true,isVariant:true,tpNetPct:10,gracePeriodSec:180,aliases:['ap3-3m-10%','ap3-3m-net10','s14_beta_3m_net10','sce14_beta_3m_net10']},
] as const;

export type ApLaneKey=typeof AP_LANES[number]['key'];
export function resolveApLane(raw:string){const id=String(raw||'').toLowerCase().trim();
 return AP_LANES.find(l=>l.id.toLowerCase()===id || (l.aliases as readonly string[]).includes(id));}
export const isNet10=(raw:string)=>resolveApLane(raw)?.net10===true;
export const isApVariant=(raw:string)=>resolveApLane(raw)?.isVariant===true;

export function freshApNet10(key:ApLaneKey):ScenarioState {
 const lane=AP_LANES.find(l=>l.key===key&&l.isVariant);if(!lane)throw Error('INVALID_VARIANT_LANE');
 const tpDesc=`full liquidation net TP +${lane.tpNetPct}%`;
 const graceDesc=lane.gracePeriodSec===180?'Delay Umur Token >= 3m (180s)':lane.gracePeriodSec>0?`Grace Period ${lane.gracePeriodSec}s`:'no grace';
 return {id:lane.id,name:lane.label,description:`PAPER ONLY · Saldo awal $40; modal entry default $5; ${graceDesc}; ${tpDesc}. Unmatched legacy capital cohort — not fair performance A/B.`,
 initialCash:40,availableCash:40,investedCash:0,totalFeesPaid:0,realizedPnl:0,unrealizedPnl:0,totalPortfolioValue:40,apCapitalVersion:3,
  wins:0,losses:0,totalTrades:0,winRate:0,openPositions:[],closedTrades:[],recentEvents:[],apBoughtMints:[],apTrackers:{}};
}
