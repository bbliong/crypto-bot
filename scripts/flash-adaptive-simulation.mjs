import { assignEntryGuard, observeGuardExit, emptyGuardState } from './flash-adaptive-guards.mjs';
import { positionHoldSeconds } from './flash-dev-holding-band.mjs';
import { DUMP_RECOVERY_EXIT } from './flash-dump-recovery.mjs';
export function buildFullTradeTimeline(trade, allShadows) {
  const baseSnaps = Array.isArray(trade.priceSnapshots)
    ? trade.priceSnapshots.map((s) => ({ sec: Number(s.sec || 0), pnlPct: Number(s.pnlPct || 0) }))
    : [];
  const exitSec = Number(trade.elapsedSeconds || 0);
  if (Number.isFinite(trade.pnlPercent) && !baseSnaps.some(s => s.sec === exitSec)) {
    baseSnaps.push({ sec: exitSec, pnlPct: trade.pnlPercent });
  }
  if (trade.exitReason === DUMP_RECOVERY_EXIT && trade.exitPriceUsd > 0 && Number.isFinite(trade.pnlPercent)) {
    const observed = baseSnaps.find(s => s.sec === exitSec);
    if (observed) Object.assign(observed, { pnlPct: trade.pnlPercent, recoveryExit: true });
  }
  baseSnaps.sort((a,b) => a.sec-b.sec);
  const lastBaseSec = baseSnaps.length ? baseSnaps[baseSnaps.length - 1].sec : (trade.elapsedSeconds || 0);

  // Jangan sambung shadow kalau posisi aslinya sudah rugpull
  if ((trade.pnlPercent || 0) <= -90 || /RUG|LP_REMOVE/i.test(trade.exitReason || '')) {
    const terminalSec = Number(trade.elapsedSeconds || lastBaseSec);
    const terminalPnl = Number(trade.pnlPercent || 0);
    const snaps = [...baseSnaps.filter(s => s.sec < terminalSec), { sec: terminalSec, pnlPct: terminalPnl }];
    return { snaps, shadowMatched: false, fullPeakPct: snaps.reduce((m, s) => Math.max(m, s.pnlPct), 0), rugSec: terminalPnl <= -90 ? terminalSec : null };
  }

  const shadow = allShadows.filter(
    s => s.mint === trade.mint && s.rejectReason === 'POST_EXIT_SHADOW' && Math.abs((s.rejectedAtMs || 0) - (trade.exitTime || 0)) <= 120_000
  ).sort((a,b) => Math.abs(a.rejectedAtMs-trade.exitTime)-Math.abs(b.rejectedAtMs-trade.exitTime))[0];
  if (!shadow) {
    return { snaps: baseSnaps, shadowMatched: false, fullPeakPct: baseSnaps.reduce((m, s) => Math.max(m, s.pnlPct), 0), rugSec: null };
  }

  const offsetSec = shadow.poolCreatedAtMs
    ? Math.max(0, Math.round((trade.entryTime - shadow.poolCreatedAtMs) / 1000))
    : (trade.distributionWaitSeconds || 0);

  const rawPost = (Array.isArray(shadow.ammSnapshots) && shadow.ammSnapshots.length)
    ? shadow.ammSnapshots
    : (Array.isArray(shadow.priceSnapshots) ? shadow.priceSnapshots : []);

  const merged = [...baseSnaps];
  let prevSec = lastBaseSec;
  for (const s of rawPost) {
    const holdSec = Math.round(Number(s.sec || 0) - offsetSec);
    if (holdSec <= prevSec) continue;
    const shadowBase = rawPost === shadow.ammSnapshots ? shadow.firstAmmPriceUsd : shadow.firstPriceUsd;
    const priceUsd = Number(s.priceUsd) > 0 ? Number(s.priceUsd)
      : shadowBase > 0 && Number.isFinite(s.pnlPct) ? shadowBase * (1 + s.pnlPct / 100) : NaN;
    const pnlPct = trade.entryPriceUsd > 0 ? (priceUsd / trade.entryPriceUsd - 1) * 100 : NaN;
    if (!Number.isFinite(pnlPct)) continue;
    merged.push({ sec: holdSec, pnlPct: +pnlPct.toFixed(2) });
    prevSec = holdSec;
  }

  let rugSec = null;
  if (shadow.removed && shadow.removedAtSec != null) {
    const rSec = Math.max(0, Math.round(shadow.removedAtSec - offsetSec));
    const safe = merged.filter(s => s.sec < rSec);
    merged.splice(0, merged.length, ...safe, { sec: rSec, pnlPct: -100 });
    rugSec = rSec;
  }

  const fullPeakPct = merged.reduce((m, s) => Math.max(m, s.pnlPct), 0);
  return { snaps: merged, shadowMatched: true, fullPeakPct: +fullPeakPct.toFixed(1), rugSec };
}

export function simulatePolicyOnTrades(items, cfg) {
  const state = structuredClone(cfg.initialGuardState || emptyGuardState());
  const config = cfg.guardConfig || { enabled: false };
  const pending = (cfg.initialPendingExits || []).map(t => ({time:t.exitTime, trade:t}));
  let sumPct=0,wins=0,rugs=0,totalHold=0,count=0,unsupported=0;
  const exits=[];
  for(const item of [...items].sort((a,b)=>a.trade.entryTime-b.trade.entryTime)) {
    const t=item.trade;
    pending.sort((a,b)=>a.time-b.time);
    while(pending.length && pending[0].time<=t.entryTime) observeGuardExit(state,pending.shift().trade);
    const guard=assignEntryGuard(state,t,config);
    let result=null;
    if(item.fixedOutcome) result={pnl:t.pnlPercent,sec:(t.exitTime-t.entryTime)/1000};
    const deadline=Math.max(0,Math.min(positionHoldSeconds(cfg.maxHold>0?cfg.maxHold:Infinity,{...t,adaptiveGuard:guard}),
      cfg.maxPoolAge>0?cfg.maxPoolAge-(item.poolAgeAtEntrySec||0):Infinity));
    let peak=0;
    for(const s of item.snaps) {
      if(result) break;
      if(s.sec>=deadline && s.sec>deadline+2) break; // No quote at the intended exit: never invent a fill.
      if(item.rugSec!=null && s.sec>=item.rugSec) {result={pnl:-100,sec:item.rugSec};break;}
      if(s.recoveryExit) {result={pnl:s.pnlPct,sec:s.sec};break;}
      peak=Math.max(peak,s.pnlPct);
      if(cfg.sl!==0 && s.pnlPct<=cfg.sl) result={pnl:s.pnlPct,sec:s.sec};
      else if(cfg.tp>0 && s.pnlPct>=cfg.tp) result={pnl:s.pnlPct,sec:s.sec};
      else if(cfg.trailTrig>0 && peak>=cfg.trailTrig && peak-s.pnlPct>=cfg.trailDist) result={pnl:s.pnlPct,sec:s.sec};
      else if(s.sec>=deadline) result={pnl:s.pnlPct,sec:s.sec};
    }
    if(!result) {unsupported++;continue;}
    const end=t.entryTime+result.sec*1000;
    pending.push({time:end,trade:{...t,exitTime:end,pnlPercent:result.pnl}});
    exits.push({mint:t.mint,...result,guard,fixedOutcome:!!item.fixedOutcome});
    if(item.fixedOutcome)continue;
    count++;sumPct+=result.pnl;totalHold+=result.sec;if(result.pnl>0)wins++;if(result.pnl<=-90)rugs++;
  }
  return { valid:unsupported===0,unsupported,sumPct:+sumPct.toFixed(1),wins,rugs,count,
    avgHoldSec:count?+(totalHold/count).toFixed(1):0,exits,
    params:{tpPercent:cfg.tp,trailingTriggerPercent:cfg.trailTrig,trailingDistancePercent:cfg.trailDist,
      hardTimeoutSeconds:cfg.maxHold,maxPoolAgeSeconds:cfg.maxPoolAge,stopLossPercent:cfg.sl} };
}
