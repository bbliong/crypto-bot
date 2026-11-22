import type {ScenarioState} from './multi-scenario-dryrun-engine.js';

export interface ApLaneDef {
  key: string;
  id: string;
  label: string;
  parentKey: string;
  net10: boolean;
  isVariant: boolean;
  tpNetPct: number;
  gracePeriodSec: number;
  timeoutSec: number;
  stopLossPct: number;
  slMinTicks?: number;
  active: boolean;
  isGuarded?: boolean;
  aliases: readonly string[];
}

export const AP_LANES = [
  // --- AP-GOLDEN SCALPER LANES (Deactivated / Inactive) ---
  {
    key: 'ap_golden',
    id: 'SCENARIO_AP_GOLDEN',
    label: 'AP-GOLDEN 4% (Baseline Safe)',
    parentKey: 'ap_golden',
    net10: true,
    isVariant: true,
    tpNetPct: 4,
    gracePeriodSec: 0,
    timeoutSec: 60,
    stopLossPct: -15,
    slMinTicks: 3,
    active: false,
    aliases: ['golden', 'ap_golden', 'ap-golden', 'zero_rug', 'scalp4', 'ap_scalp', 'ap1', 'ap_golden_4', 'golden4', 'sce_golden']
  },
  {
    key: 'ap_golden_6',
    id: 'SCENARIO_AP_GOLDEN_6',
    label: 'AP-GOLDEN 6% (Conservative Boost)',
    parentKey: 'ap_golden',
    net10: true,
    isVariant: true,
    tpNetPct: 6,
    gracePeriodSec: 0,
    timeoutSec: 60,
    stopLossPct: -15,
    slMinTicks: 3,
    active: false,
    aliases: ['golden6', 'ap_golden_6', 'ap-golden-6', 'golden_6', 'scalp6', 'sce_golden_6']
  },
  {
    key: 'ap_golden_8',
    id: 'SCENARIO_AP_GOLDEN_8',
    label: 'AP-GOLDEN 8% (Sweet Spot Profit)',
    parentKey: 'ap_golden',
    net10: true,
    isVariant: true,
    tpNetPct: 8,
    gracePeriodSec: 0,
    timeoutSec: 60,
    stopLossPct: -15,
    slMinTicks: 3,
    active: false,
    aliases: ['golden8', 'ap_golden_8', 'ap-golden-8', 'golden_8', 'scalp8', 'sce_golden_8']
  },
  {
    key: 'ap_golden_10',
    id: 'SCENARIO_AP_GOLDEN_10',
    label: 'AP-GOLDEN 10% (Aggressive Target)',
    parentKey: 'ap_golden',
    net10: true,
    isVariant: true,
    tpNetPct: 10,
    gracePeriodSec: 0,
    timeoutSec: 60,
    stopLossPct: -15,
    slMinTicks: 3,
    active: false,
    aliases: ['golden10', 'ap_golden_10', 'ap-golden-10', 'golden_10', 'scalp10', 'sce_golden_10']
  },

  // 🎯 SCENARIO AP-LATEGEN: Gen 4 & Gen 5 Runner Hunter (+30% Net TP, Grace 25s)
  {
    key: 'ap_lategen_30',
    id: 'SCENARIO_AP_LATEGEN_30',
    label: 'AP-LATEGEN 30% (Gen 4 & 5 Runner Hunter)',
    parentKey: 'ap_lategen',
    net10: true,
    isVariant: true,
    tpNetPct: 30,
    gracePeriodSec: 25,
    timeoutSec: 180,
    stopLossPct: -15,
    slMinTicks: 3,
    active: true,
    aliases: ['lategen', 'ap_lategen', 'gen45', 'sce_lategen', 'lategen30', 'ap_lategen_30', 'late_gen']
  },

  // 🌕 SCENARIO AP-LATEGEN-MOON: Gen 4 & Gen 5 Moonshot Runner (+100% Net TP 2x, Grace 25s, Timeout 600s, SL -20%)
  {
    key: 'ap_lategen_moon_100',
    id: 'SCENARIO_AP_LATEGEN_MOON_100',
    label: 'AP-LATEGEN-MOON 100% (Gen 4-5 Moonshot Runner)',
    parentKey: 'ap_lategen',
    net10: true,
    isVariant: true,
    tpNetPct: 100,
    gracePeriodSec: 25,
    timeoutSec: 600,
    stopLossPct: -20,
    slMinTicks: 3,
    active: true,
    aliases: ['lategen_moon', 'ap_lategen_moon', 'lategen100', 'ap_lategen_moon_100', 'moon100', 'sce_lategen_moon', 'sce_lategen_100']
  },

  // 👑 SCENARIO AP-GOLDEN-RULES: Strict Combo Runner Hunter (+30% Net TP, Grace 15s Golden Rules)
  {
    key: 'ap_golden_rules_30',
    id: 'SCENARIO_AP_GOLDEN_RULES_30',
    label: 'AP-GOLDEN-RULES 30% (Strict Combo Runner Hunter)',
    parentKey: 'ap_golden_rules',
    net10: true,
    isVariant: true,
    tpNetPct: 30,
    gracePeriodSec: 15,
    timeoutSec: 180,
    stopLossPct: -15,
    slMinTicks: 3,
    active: true,
    aliases: ['golden_rules', 'ap_golden_rules', 'strict30', 'ap_strict_30', 'goldenrules', 'sce_golden_rules', 'ap_golden_rules_30']
  },

  // 💎 SCENARIO AP-PATTERN15S: Whale Conviction & 15s Micro-Pattern Hunter (+30% Net TP, Grace 15s)
  {
    key: 'ap_pattern15s_30',
    id: 'SCENARIO_AP_PATTERN15S_30',
    label: 'AP-PATTERN15S 30% (Whale Conviction & 15s Pattern Hunter)',
    parentKey: 'ap_pattern15s',
    net10: true,
    isVariant: true,
    tpNetPct: 30,
    gracePeriodSec: 15,
    timeoutSec: 180,
    stopLossPct: -15,
    slMinTicks: 3,
    active: true,
    aliases: ['pattern15s', 'ap_pattern15s', 'conviction30', 'ap_conviction_30', 'pattern30', 'sce_pattern15s', 'ap_pattern15s_30']
  },

  // 🏆 SCENARIO AP-TRIFECTA-LATEGEN: Gen >= 4 Confluence (Whale Hold + Inflow <= 25 + Bundler >= 5%, Net TP +30%, Timeout 90s)
  {
    key: 'ap_trifecta_lategen_30',
    id: 'SCENARIO_AP_TRIFECTA_LATEGEN_30',
    label: 'AP-TRIFECTA-LATEGEN 30% (Gen >= 4 Confluence)',
    parentKey: 'ap_trifecta_lategen',
    net10: true,
    isVariant: true,
    tpNetPct: 30,
    gracePeriodSec: 20,
    timeoutSec: 90,
    stopLossPct: -15,
    slMinTicks: 3,
    active: true,
    aliases: ['trifecta_lategen', 'ap_trifecta_lategen', 'trifecta_late', 'ap_trifecta_lategen_30', 'trifecta45']
  },

  // 🌐 SCENARIO AP-TRIFECTA-ALLGEN: All-Gen Confluence (Whale 100% Hold + Inflow <= 25 + Bundler >= 5%, Net TP +30%, Timeout 90s)
  {
    key: 'ap_trifecta_allgen_30',
    id: 'SCENARIO_AP_TRIFECTA_ALLGEN_30',
    label: 'AP-TRIFECTA-ALLGEN 30% (All-Gen Trifecta Confluence)',
    parentKey: 'ap_trifecta_allgen',
    net10: true,
    isVariant: true,
    tpNetPct: 30,
    gracePeriodSec: 20,
    timeoutSec: 90,
    stopLossPct: -15,
    slMinTicks: 3,
    active: true,
    aliases: ['trifecta_allgen', 'ap_trifecta_allgen', 'trifecta_all', 'ap_trifecta_allgen_30', 'trifecta_all_gen']
  },

  // =========================================================================
  // 🛡️ GUARDED SCENARIO COHORTS (P1 Zero-Lag Dump Protector + P2 Pre-Entry Gate)
  // =========================================================================
  {
    key: 'ap_lategen_30_g',
    id: 'SCENARIO_AP_LATEGEN_30_GUARDED',
    label: 'AP-LATEGEN 30% [GUARDED P1+P2]',
    parentKey: 'ap_lategen',
    net10: true,
    isVariant: true,
    isGuarded: true,
    tpNetPct: 30,
    gracePeriodSec: 25,
    timeoutSec: 180,
    stopLossPct: -15,
    slMinTicks: 3,
    active: true,
    aliases: ['lategen_g', 'ap_lategen_g', 'lategen30_g', 'ap_lategen_30_g']
  },
  {
    key: 'ap_lategen_moon_100_g',
    id: 'SCENARIO_AP_LATEGEN_MOON_100_GUARDED',
    label: 'AP-LATEGEN-MOON 100% [GUARDED P1+P2]',
    parentKey: 'ap_lategen',
    net10: true,
    isVariant: true,
    isGuarded: true,
    tpNetPct: 100,
    gracePeriodSec: 25,
    timeoutSec: 600,
    stopLossPct: -20,
    slMinTicks: 3,
    active: true,
    aliases: ['lategen_moon_g', 'ap_lategen_moon_g', 'lategen100_g', 'moon100_g']
  },
  {
    key: 'ap_golden_rules_30_g',
    id: 'SCENARIO_AP_GOLDEN_RULES_30_GUARDED',
    label: 'AP-GOLDEN-RULES 30% [GUARDED P1+P2]',
    parentKey: 'ap_golden_rules',
    net10: true,
    isVariant: true,
    isGuarded: true,
    tpNetPct: 30,
    gracePeriodSec: 15,
    timeoutSec: 180,
    stopLossPct: -15,
    slMinTicks: 3,
    active: true,
    aliases: ['golden_rules_g', 'ap_golden_rules_g', 'strict30_g', 'goldenrules_g']
  },
  {
    key: 'ap_pattern15s_30_g',
    id: 'SCENARIO_AP_PATTERN15S_30_GUARDED',
    label: 'AP-PATTERN15S 30% [GUARDED P1+P2]',
    parentKey: 'ap_pattern15s',
    net10: true,
    isVariant: true,
    isGuarded: true,
    tpNetPct: 30,
    gracePeriodSec: 15,
    timeoutSec: 180,
    stopLossPct: -15,
    slMinTicks: 3,
    active: true,
    aliases: ['pattern15s_g', 'ap_pattern15s_g', 'conviction30_g', 'pattern30_g']
  },
  {
    key: 'ap_trifecta_lategen_30_g',
    id: 'SCENARIO_AP_TRIFECTA_LATEGEN_30_GUARDED',
    label: 'AP-TRIFECTA-LATEGEN 30% [GUARDED P1+P2]',
    parentKey: 'ap_trifecta_lategen',
    net10: true,
    isVariant: true,
    isGuarded: true,
    tpNetPct: 30,
    gracePeriodSec: 20,
    timeoutSec: 90,
    stopLossPct: -15,
    slMinTicks: 3,
    active: true,
    aliases: ['trifecta_lategen_g', 'ap_trifecta_lategen_g', 'trifecta_late_g', 'trifecta45_g']
  },
  {
    key: 'ap_trifecta_allgen_30_g',
    id: 'SCENARIO_AP_TRIFECTA_ALLGEN_30_GUARDED',
    label: 'AP-TRIFECTA-ALLGEN 30% [GUARDED P1+P2]',
    parentKey: 'ap_trifecta_allgen',
    net10: true,
    isVariant: true,
    isGuarded: true,
    tpNetPct: 30,
    gracePeriodSec: 20,
    timeoutSec: 90,
    stopLossPct: -15,
    slMinTicks: 3,
    active: true,
    aliases: ['trifecta_allgen_g', 'ap_trifecta_allgen_g', 'trifecta_all_g', 'trifecta_all_gen_g']
  },

  // 🛡️💎 SCENARIO AP-BLUECHIP-SYNDICATE: All-Gen + GMGN Bluechip >= 5 + Bundler >= 30 (+30% Net TP, Grace 15s, Timeout 90s)
  {
    key: 'ap_bluechip_syndicate_30',
    id: 'SCENARIO_AP_BLUECHIP_SYNDICATE_30',
    label: '💎 TITAN BLUECHIP-SYNDICATE 30% (Whale + Bluechip >= 5 + Bundler >= 30)',
    parentKey: 'ap_bluechip_syndicate',
    net10: true,
    isVariant: true,
    tpNetPct: 30,
    gracePeriodSec: 15,
    timeoutSec: 90,
    stopLossPct: -15,
    slMinTicks: 3,
    active: true,
    aliases: ['bluechip_syndicate', 'ap_bluechip_syndicate', 'titan_30', 'titan_bluechip', 'sce_bluechip_syndicate_30']
  },
  {
    key: 'ap_bluechip_syndicate_30_g',
    id: 'SCENARIO_AP_BLUECHIP_SYNDICATE_30_GUARDED',
    label: '🛡️💎 TITAN BLUECHIP-SYNDICATE 30% [GUARDED V2]',
    parentKey: 'ap_bluechip_syndicate',
    net10: true,
    isVariant: true,
    isGuarded: true,
    tpNetPct: 30,
    gracePeriodSec: 15,
    timeoutSec: 90,
    stopLossPct: -15,
    slMinTicks: 3,
    active: true,
    aliases: ['bluechip_syndicate_g', 'ap_bluechip_syndicate_g', 'titan_30_g', 'titan_bluechip_g', 'sce_bluechip_syndicate_30_g']
  },

  // ⚡ SCENARIO AP-FLASH-RUNNER: Gen 1-3 Ultra-Fast Scalp & Pre-Dump Snatcher (+18% Net TP, Grace 3.5s, Timeout 14s, Canary Sell Exit)
  {
    key: 'ap_flash_runner_18',
    id: 'SCENARIO_AP_FLASH_RUNNER_18',
    label: '⚡ AP-FLASH-RUNNER 18% (Gen 1-3 Pre-Dump Snatcher)',
    parentKey: 'ap_flash_runner',
    net10: true,
    isVariant: true,
    tpNetPct: 18,
    gracePeriodSec: 3.5,
    timeoutSec: 14,
    stopLossPct: -10,
    slMinTicks: 2,
    active: true,
    aliases: ['flash_runner', 'ap_flash_runner', 'flash_18', 'ap_flash_18', 'sce_flash_runner_18', 'flashrunner', 'ap_flash_runner_18']
  },
  {
    key: 'ap_flash_runner_18_g',
    id: 'SCENARIO_AP_FLASH_RUNNER_18_GUARDED',
    label: '🛡️⚡ AP-FLASH-RUNNER 18% [GUARDED V2]',
    parentKey: 'ap_flash_runner',
    net10: true,
    isVariant: true,
    isGuarded: true,
    tpNetPct: 18,
    gracePeriodSec: 3.5,
    timeoutSec: 14,
    stopLossPct: -10,
    slMinTicks: 2,
    active: true,
    aliases: ['flash_runner_g', 'ap_flash_runner_g', 'flash_18_g', 'ap_flash_18_g', 'sce_flash_runner_18_g', 'flashrunner_g', 'ap_flash_runner_18_g']
  },

  // 🚀 SCENARIO 1: AP-SMARTMONEY MOONSHOT SCALP 18% (Dual-Path + Clean CTO + Canary Exit $40 + Timeout 30s)
  {
    key: 'ap_smartmoney_convergence_30',
    id: 'SCENARIO_AP_SMARTMONEY_MOONSHOT_SCALP_30',
    label: '🚀🧠 AP-SMARTMONEY [MOONSHOT SCALP 18%]',
    parentKey: 'ap_smartmoney_convergence',
    net10: true,
    isVariant: true,
    isGuarded: false,
    tpNetPct: 18,
    gracePeriodSec: 0,
    timeoutSec: 30,
    stopLossPct: -10,
    slMinTicks: 2,
    active: true,
    aliases: ['smartmoney_convergence', 'ap_smartmoney_convergence', 'smart_convergence', 'sm_consensus', 'ap_smartmoney_30', 'smartmoney_30', 'sm_scalp', 'moonshot_scalp']
  },
  // 🚀 SCENARIO 2: AP-SMARTMONEY MOONSHOT RUNNER 35% (Dual-Path + Extended 60s Hold + Canary Exit $50)
  {
    key: 'ap_smartmoney_convergence_30_g',
    id: 'SCENARIO_AP_SMARTMONEY_MOONSHOT_RUNNER_60',
    label: '🚀💎 AP-SMARTMONEY [MOONSHOT RUNNER 35%]',
    parentKey: 'ap_smartmoney_convergence',
    net10: true,
    isVariant: true,
    isGuarded: true,
    tpNetPct: 35,
    gracePeriodSec: 0,
    timeoutSec: 60,
    stopLossPct: -12,
    slMinTicks: 2,
    active: true,
    aliases: ['smartmoney_convergence_g', 'ap_smartmoney_convergence_g', 'smart_convergence_g', 'sm_consensus_g', 'ap_smartmoney_30_g', 'sm_runner', 'moonshot_runner']
  },

  // --- ARCHIVED / LEGACY LANES (Inactive - Preserved for Offline Audits & Rollback) ---
  {key:'s14',id:'SCENARIO_14_BUNDLER_RUNNER',label:'AP1 (Legacy)',parentKey:'s14',net10:false,isVariant:false,tpNetPct:0,gracePeriodSec:0,timeoutSec:240,stopLossPct:-20,active:false,aliases:['legacy_s14','s14']},
  {key:'s14_alpha',id:'SCENARIO_14_ALPHA_60S_GRACE',label:'AP2 (Legacy)',parentKey:'s14_alpha',net10:false,isVariant:false,tpNetPct:0,gracePeriodSec:60,timeoutSec:240,stopLossPct:-20,active:false,aliases:['legacy_s14_alpha','s14_alpha']},
  {key:'s14_beta',id:'SCENARIO_14_BETA_HOARDING_DEFENSE',label:'AP3 (Legacy)',parentKey:'s14_beta',net10:false,isVariant:false,tpNetPct:0,gracePeriodSec:60,timeoutSec:240,stopLossPct:-20,active:false,aliases:['legacy_s14_beta','s14_beta']},
  {key:'s14_net10',id:'SCENARIO_14_BUNDLER_RUNNER_NET10',label:'AP1-10% (Legacy)',parentKey:'s14',net10:true,isVariant:true,tpNetPct:10,gracePeriodSec:0,timeoutSec:240,stopLossPct:-20,active:false,aliases:['legacy_s14_net10','s14_net10']},
  {key:'s14_alpha_net10',id:'SCENARIO_14_ALPHA_60S_GRACE_NET10',label:'AP2-10% (Legacy)',parentKey:'s14_alpha',net10:true,isVariant:true,tpNetPct:10,gracePeriodSec:60,timeoutSec:240,stopLossPct:-20,active:false,aliases:['legacy_s14_alpha_net10','s14_alpha_net10']},
  {key:'s14_beta_net10',id:'SCENARIO_14_BETA_HOARDING_DEFENSE_NET10',label:'AP3-10% (Legacy)',parentKey:'s14_beta',net10:true,isVariant:true,tpNetPct:10,gracePeriodSec:60,timeoutSec:240,stopLossPct:-20,active:false,aliases:['legacy_s14_beta_net10','s14_beta_net10']},
  {key:'s14_net5',id:'SCENARIO_14_BUNDLER_RUNNER_NET5',label:'AP1-5% (Legacy)',parentKey:'s14',net10:true,isVariant:true,tpNetPct:5,gracePeriodSec:0,timeoutSec:240,stopLossPct:-20,active:false,aliases:['legacy_s14_net5','s14_net5']},
  {key:'s14_alpha_net5',id:'SCENARIO_14_ALPHA_60S_GRACE_NET5',label:'AP2-5% (Legacy)',parentKey:'s14_alpha',net10:true,isVariant:true,tpNetPct:5,gracePeriodSec:60,timeoutSec:240,stopLossPct:-20,active:false,aliases:['legacy_s14_alpha_net5','s14_alpha_net5']},
  {key:'s14_beta_net5',id:'SCENARIO_14_BETA_HOARDING_DEFENSE_NET5',label:'AP3-5% (Legacy)',parentKey:'s14_beta',net10:true,isVariant:true,tpNetPct:5,gracePeriodSec:60,timeoutSec:240,stopLossPct:-20,active:false,aliases:['legacy_s14_beta_net5','s14_beta_net5']},
  {key:'s14_g45_net10',id:'SCENARIO_14_BUNDLER_RUNNER_G45_NET10',label:'AP1-45s-10% (Legacy)',parentKey:'s14',net10:true,isVariant:true,tpNetPct:10,gracePeriodSec:45,timeoutSec:240,stopLossPct:-20,active:false,aliases:['legacy_s14_g45_net10','s14_g45_net10']},
  {key:'s14_alpha_g45_net10',id:'SCENARIO_14_ALPHA_45S_GRACE_NET10',label:'AP2-45s-10% (Legacy)',parentKey:'s14_alpha',net10:true,isVariant:true,tpNetPct:10,gracePeriodSec:45,timeoutSec:240,stopLossPct:-20,active:false,aliases:['legacy_s14_alpha_g45_net10','s14_alpha_g45_net10']},
  {key:'s14_beta_g45_net10',id:'SCENARIO_14_BETA_45S_HOARDING_NET10',label:'AP3-45s-10% (Legacy)',parentKey:'s14_beta',net10:true,isVariant:true,tpNetPct:10,gracePeriodSec:45,timeoutSec:240,stopLossPct:-20,active:false,aliases:['legacy_s14_beta_g45_net10','s14_beta_g45_net10']},
  {key:'s14_3m_net10',id:'SCENARIO_14_BUNDLER_RUNNER_3M_NET10',label:'AP1-3m-10% (Legacy)',parentKey:'s14',net10:true,isVariant:true,tpNetPct:10,gracePeriodSec:180,timeoutSec:240,stopLossPct:-20,active:false,aliases:['legacy_s14_3m_net10','s14_3m_net10']},
  {key:'s14_alpha_3m_net10',id:'SCENARIO_14_ALPHA_3M_GRACE_NET10',label:'AP2-3m-10% (Legacy)',parentKey:'s14_alpha',net10:true,isVariant:true,tpNetPct:10,gracePeriodSec:180,timeoutSec:240,stopLossPct:-20,active:false,aliases:['legacy_s14_alpha_3m_net10','s14_alpha_3m_net10']},
  {key:'s14_beta_3m_net10',id:'SCENARIO_14_BETA_3M_HOARDING_NET10',label:'AP3-3m-10% (Legacy)',parentKey:'s14_beta',net10:true,isVariant:true,tpNetPct:10,gracePeriodSec:180,timeoutSec:240,stopLossPct:-20,active:false,aliases:['legacy_s14_beta_3m_net10','s14_beta_3m_net10']},
] as const;

export const ACTIVE_AP_LANES = AP_LANES.filter(l => l.active);
export type ApLaneKey = typeof AP_LANES[number]['key'];

export function resolveApLane(raw: string) {
  const id = String(raw || '').toLowerCase().trim();
  return AP_LANES.find(l => l.id.toLowerCase() === id || (l.aliases as readonly string[]).includes(id) || l.key.toLowerCase() === id);
}

export const isNet10 = (raw: string) => {
  const lane = resolveApLane(raw);
  return Boolean(lane && lane.net10 && lane.parentKey !== 'ap_golden' && lane.parentKey !== 'ap_lategen' && lane.parentKey !== 'ap_golden_rules' && lane.parentKey !== 'ap_pattern15s' && lane.parentKey !== 'ap_trifecta_lategen' && lane.parentKey !== 'ap_trifecta_allgen' && lane.parentKey !== 'ap_bluechip_syndicate' && lane.parentKey !== 'ap_flash_runner' && lane.parentKey !== 'ap_smartmoney_convergence');
};
export const isApVariant = (raw: string) => resolveApLane(raw)?.isVariant === true;

export function freshApNet10(key: ApLaneKey): ScenarioState {
  const lane = AP_LANES.find(l => l.key === key);
  if (!lane) throw Error('INVALID_VARIANT_LANE: ' + key);
  const tpDesc = `Full liquidation Net TP +${lane.tpNetPct}%`;
  const timeoutDesc = `Hard Timeout ${lane.timeoutSec}s`;
  const filterDesc = lane.parentKey === 'ap_smartmoney_convergence'
    ? (('isGuarded' in lane && lane.isGuarded)
        ? `Dual-Path Moonshot (BC>=5 OR 5mk $800) + Clean CTO + Holders 80-5000 + Canary Exit ($50) + Timeout ${lane.timeoutSec}s + Net TP +${lane.tpNetPct}% + SL ${lane.stopLossPct}%`
        : `Dual-Path Moonshot (BC>=5 OR 5mk $800) + Clean CTO + Holders 80-5000 + Canary Exit ($40) + Timeout ${lane.timeoutSec}s + Net TP +${lane.tpNetPct}% + SL ${lane.stopLossPct}%`)
    : lane.parentKey === 'ap_flash_runner'
    ? `Hanya Gen 1-3 + Whale Min 20 SOL + Grace 3.5s + Canary Sell Exit (>= 0.5 SOL) + Timeout 14s + Net TP +${lane.tpNetPct}% + SL ${lane.stopLossPct}% (${lane.slMinTicks || 2} ticks)`
    : lane.parentKey === 'ap_bluechip_syndicate'
    ? `All-Gen (Gen >= 1) + GMGN Bluechip >= 5 + Bundler >= 30 + Whale Min 10 SOL + Whale Retain >= 70% + Grace 15s + Timeout 90s + Net TP +${lane.tpNetPct}% + SL ${lane.stopLossPct}% (${lane.slMinTicks || 3} ticks)`
    : lane.parentKey === 'ap_trifecta_lategen'
    ? `Gen >= 4 + Whale Hold (Sell <= $150) + Inflow <= 25 + Bundler Confluence + Grace 20s + Timeout 90s + Net TP +${lane.tpNetPct}% + SL ${lane.stopLossPct}% (${lane.slMinTicks || 3} ticks)`
    : lane.parentKey === 'ap_trifecta_allgen'
    ? `All-Gen (Gen >= 1) + Whale 100% Hold + Inflow <= 25 + Bundler Confluence + Grace 20s + Timeout 90s + Net TP +${lane.tpNetPct}% + SL ${lane.stopLossPct}% (${lane.slMinTicks || 3} ticks)`
    : lane.parentKey === 'ap_pattern15s'
    ? `All-Gen (Gen >= 1) + Whale Min 10 SOL + Whale Retain >= 70% + Grace 15s + Surge 5-54% (Anti-Dump) + SL ${lane.stopLossPct}% (${lane.slMinTicks || 3} ticks)`
    : lane.parentKey === 'ap_golden_rules'
    ? `Gen >= 4 + Grace 15s + Early Surge >= +5% + FOMO Cap <= +54% + SL ${lane.stopLossPct}% (${lane.slMinTicks || 3} ticks)`
    : lane.key === 'ap_lategen_moon_100'
    ? `Hanya Gen 4 & Gen 5 + Grace Window 25s + FOMO Cap <= +54% + Moonshot Ride 600s + Net TP +100% (2x) + SL ${lane.stopLossPct}% (${lane.slMinTicks || 3} ticks)`
    : lane.parentKey === 'ap_lategen'
    ? `Hanya Gen 4 & Gen 5 + Grace Window 25s + FOMO Cap <= +54% + SL ${lane.stopLossPct}% (${lane.slMinTicks || 3} ticks)`
    : lane.active ? 'Holders 40-200 + Anti-Shedding Guard' : 'Legacy Settings';
  return {
    id: lane.id,
    name: lane.label,
    description: `PAPER ONLY · Saldo awal $40.00; modal entry $5.00; ${timeoutDesc}; ${tpDesc}; ${filterDesc}.`,
    initialCash: 40,
    availableCash: 40,
    investedCash: 0,
    totalFeesPaid: 0,
    realizedPnl: 0,
    unrealizedPnl: 0,
    totalPortfolioValue: 40,
    apCapitalVersion: 4,
    wins: 0,
    losses: 0,
    totalTrades: 0,
    winRate: 0,
    openPositions: [],
    closedTrades: [],
    recentEvents: [],
    apBoughtMints: [],
    apTrackers: {}
  };
}
