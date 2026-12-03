// Exploratory paper replay. Rebuy buy-side quotes are approximated, never actual orders.
export function tokenCycleReplay(item, cfg) {
 const maxRebuys=cfg.maxRebuys??2;
 if(!Number.isInteger(maxRebuys)||maxRebuys<0)throw Error('maxRebuys must be a nonnegative integer');
 const quotes=item.points;const terminal=item.rugSec;const horizon=600;const fills=[];let fees=0,net=0,unsupported=false;
 const gas=.000225*(item.trade.stakeUsd>0&&item.trade.stakeSol>0?item.trade.stakeUsd/item.trade.stakeSol:100);
 const quoteAt=target=>{
  if(terminal!=null&&terminal<=target)return{sec:target,price:0};
  const q=quotes.find(q=>q.sec+1e-6>=target);
  if(terminal!=null&&(!q||terminal<=q.sec))return terminal-target<=15?{sec:terminal,price:0}:null;
  if(!q||q.sec-target>15)return null;
  return{sec:q.sec,price:1+q.pnl/100};
 };
 function close(entry,at,reason){const q=quoteAt(at+2);if(!q){unsupported=true;return null;}const sell=q.price*.99;const pnl=entry.rebuy?(sell/entry.price-1)*100:(sell-1)*100;const fee=.5*(q.price>0?.02:.01)+gas*(q.price>0?2:1);const profit=.5*pnl/100-fee;fees+=fee;net+=profit;const row={entrySec:entry.sec,exitSec:q.sec,entryPrice:entry.price,pnlPct:pnl,netUsd:profit,feeUsd:fee,reason:q.price===0?'NO_ROUTE':reason,rebuy:entry.rebuy,entrySignalSec:entry.signalSec??0,exitSignalSec:at};fills.push(row);return row;}
 function hold(entry){const actualGuard=item.trade.adaptiveGuard;const first=actualGuard?.enabled?actualGuard.firstSymbol:item.firstSymbol;const postRug=actualGuard?.enabled&&actualGuard.postRug&&!entry.rebuy;const cap=Math.min(first?90:Infinity,postRug?60:Infinity,entry.rebuy?120:cfg.hold);
  const deadline=Math.min(horizon,entry.sec+cap);let peak=0,watch=null,low=0;
  for(let j=0;j<quotes.length;j++){const q=quotes[j];if(q.sec<entry.sec)continue;if(q.sec>=deadline)return close(entry,deadline,'TIMEOUT');
   const price=1+q.pnl/100;const pnl=entry.rebuy?(price/entry.price-1)*100:q.pnl;peak=Math.max(peak,pnl);
   const tp=entry.rebuy?cfg.rebuyTp:75,tr=entry.rebuy?20:0,dist=8;
   if(pnl>=tp)return close(entry,q.sec,'TP');if(tr&&peak>=tr&&peak-pnl>=dist)return close(entry,q.sec,'TRAIL');
   if(!cfg.health){if(pnl<=-20)return close(entry,q.sec,'SL');continue;}
   if(pnl<=-40)return close(entry,q.sec,'HARD_SL');
   const previous=quotes.slice(0,j).filter(p=>q.sec-p.sec<=30&&p.sec>=entry.sec);
   const structureBroken=previous.length>=3&&q.sec-previous[0].sec>=15&&price<Math.min(...previous.map(p=>1+p.pnl/100))*.97;
   if(structureBroken)return close(entry,q.sec,'STRUCTURE_BREAK');
   if(pnl<=-20){if(watch==null){watch=q.sec;low=price;}low=Math.min(low,price);
    if(q.sec-watch>=10&&price/low<1.05)return close(entry,q.sec,'WEAKNESS_CONFIRMED');
   }else watch=null;
  }
  if(terminal!=null&&terminal<=deadline)return close(entry,terminal,'NO_ROUTE');
  unsupported=true;return null;
 }
 let last=hold({sec:0,price:1,rebuy:false});if(!last||last.reason==='NO_ROUTE'||!cfg.reentry)return{netUsd:net,feesUsd:fees,fills,unsupported};
 let rounds=0;
 while(rounds<maxRebuys&&last.exitSec<horizon-30&&net>-.25){let peak=null,trough=null,entry=null;const cooldownEnd=last.exitSec+60;let previous=null;
  for(const q of quotes){if(q.sec<=last.exitSec)continue;if(q.sec>=horizon||terminal!=null&&q.sec>=terminal)break;const price=1+q.pnl/100;
   if(peak==null||price>peak){peak=price;trough=price;}else trough=Math.min(trough,price);
   const aliveAge=item.poolAgeAtEntrySec+q.sec;
   const recent=quotes.filter(p=>p.sec<=q.sec&&p.sec>=q.sec-30);
   const continuous=recent.length>=3&&recent.at(-1).sec-recent[0].sec>=15&&recent.every((p,i)=>i===0||p.sec-recent[i-1].sec<=15);
   const drawdown=100*(1-trough/peak),rebound=100*(price/trough-1);
   if(q.sec>=cooldownEnd&&aliveAge>=cfg.age&&continuous&&drawdown>=cfg.dip&&rebound>=cfg.bounce&&previous!=null&&price>previous){
    const buy=quoteAt(q.sec+2);if(buy&&buy.price>0){entry={sec:buy.sec,price:buy.price*1.01,rebuy:true,signalSec:q.sec};}break;
   }previous=price;
  }
  if(!entry)break;rounds++;last=hold(entry);if(!last||last.reason==='NO_ROUTE')break;
 }
 return{netUsd:net,feesUsd:fees,fills,unsupported};
}
