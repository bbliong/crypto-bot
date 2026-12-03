// Research-only historical entry-delay replay; no orders or policy writes.
import{createExitResearchSimulator}from'./research-flash-exit-core.mjs';
export function replayWaitingEntry(x,delay,{mode='DELAY_ONLY',policy={tp:75,h:270,cap:310,sl:-20,tr:0,dist:0}}={}){
 if(!Number.isFinite(delay)||delay<0)throw Error('Delay must be nonnegative');
 let entrySec=0,buy=1;
 if(delay>0){const target=delay+2,q=x.points.find(q=>q.sec>=target);
  if(x.rugSec!=null&&x.rugSec<=target)return{skipped:true,reason:'NO_ROUTE_BEFORE_BUY'};
  if(x.rugSec!=null&&(!q||x.rugSec<=q.sec)){if(x.rugSec-target<=15)return{skipped:true,reason:'NO_ROUTE_BEFORE_BUY'};return{unsupported:true};}
  if(!q||q.sec-target>15)return{unsupported:true};entrySec=q.sec;buy=(1+q.pnl/100)*1.01;
 }
 const decisionQuotes=x.points.filter(q=>q.sec<=entrySec),last=decisionQuotes.at(-1),low=Math.min(...decisionQuotes.map(q=>1+q.pnl/100));
 if(delay>0&&mode==='RECHECK'&&last){const p=1+last.pnl/100;const dump=low<=.9,recovered=p>=.98&&p/low>=1.05;
  if(last.pnl<=-10||last.pnl>=15||dump&&!recovered)return{skipped:true,reason:'PRICE_RECHECK'};
 }
 const shifted={...x,points:x.points.filter(q=>q.sec>=entrySec).map(q=>({...q,sec:q.sec-entrySec,pnl:((1+q.pnl/100)/buy-1)*100})),signals:x.signals.filter(q=>q.sec>=entrySec).map(q=>({...q,sec:q.sec-entrySec,pnl:((1+q.pnl/100)/buy-1)*100})),rugSec:x.rugSec!=null?x.rugSec-entrySec:null,poolAgeAtEntrySec:x.poolAgeAtEntrySec+entrySec};if(!shifted.points.length||shifted.points[0].sec>0)shifted.points.unshift({sec:0,pnl:0});
 const guard=x.trade.adaptiveGuard;shifted.firstSymbol=guard?.enabled?!!guard.firstSymbol:x.firstSymbol;const e=createExitResearchSimulator([shifted]),r=e.sim(shifted,policy,!!guard?.postRug,guard?.enabled!==false,2,.01);if(r[2]===5)return{unsupported:true};const p=r[0],gas=.000225*(x.trade.stakeUsd/x.trade.stakeSol||100),fee=.5*(p<=-99?.01:.02)+gas*(p<=-99?1:2);return{netUsd:.5*p/100-fee,feeUsd:fee,rug:p<=-99,entrySec,exitSec:entrySec+r[1],pnlPct:p};}
