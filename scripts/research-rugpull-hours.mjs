#!/usr/bin/env node
// Descriptive entry/exit hour frequencies. Never changes trading policy.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const [snapshotFile, outputDir, configFile] = process.argv.slice(2);
if(!snapshotFile || !outputDir)throw Error('Usage: frozen_snapshot output_dir [guard_config]');
const raw=fs.readFileSync(snapshotFile);const snapshot=JSON.parse(raw);
const trades=snapshot.rows;
const shifted=ms=>new Date(ms+7*3600000);
const date=ms=>shifted(ms).toISOString().slice(0,10);
const wib=ms=>shifted(ms).toISOString().replace('T',' ').slice(0,19);
const isRug=t=>Number(t.pnlPercent)<=-99;
function hourly(rows, timeKey, rugCheck){
 return Array.from({length:24},(_,hour)=>{
  const group=rows.filter(r=>shifted(r[timeKey]).getUTCHours()===hour);
  const rugs=group.filter(rugCheck);
  const byDate={};
  for(const r of group){const d=date(r[timeKey]);byDate[d]||={total:0,rugs:0};byDate[d].total++;if(rugCheck(r))byDate[d].rugs++;}
  const n=group.length,k=rugs.length,p=n?k/n:0,z=1.96;
  const center=n?(p+z*z/(2*n))/(1+z*z/n):0;
  const half=n?z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/(1+z*z/n):0;
  return {hourWib:hour,label:`${String(hour).padStart(2,'0')}.00–${String(hour).padStart(2,'0')}.59`,
   total:n,rugs:k,ratePct:n?+(p*100).toFixed(4):null,observedDays:Object.keys(byDate).length,
   rugDays:new Set(rugs.map(r=>date(r[timeKey]))).size,
   wilson95Pct:n?[Math.max(0,center-half)*100,Math.min(1,center+half)*100]:null,byDate};
 });
}
const adaptive=trades.filter(t=>t.laneId==='lane5');
const byMint=new Map();
for(const trade of trades){const group=byMint.get(trade.mint)||[];group.push(trade);byMint.set(trade.mint,group);}
const tokens=[...byMint].map(([mint,group])=>({mint,symbol:group.find(t=>t.symbol&&t.symbol!=='SYNDICATE')?.symbol||group[0].symbol,
 entryTime:Math.min(...group.map(t=>t.entryTime)),rug:group.some(isRug),
 rugExitTime:group.some(isRug)?Math.min(...group.filter(isRug).map(t=>t.exitTime)):null,
 lanes:[...new Set(group.map(t=>t.laneId))]}));
const allEntry=hourly(tokens,'entryTime',t=>t.rug);
const adaptiveEntry=hourly(adaptive,'entryTime',isRug);
const adaptiveExit=hourly(adaptive,'exitTime',isRug);
const guardConfig=configFile?JSON.parse(fs.readFileSync(configFile)):{};
const activation=guardConfig.activatedAtMs;
const guardSplit=activation?['before','after'].map(period=>{
 const rows=adaptive.filter(t=>period==='before'?t.entryTime<activation:t.entryTime>=activation);
 return {period,trades:rows.length,rugs:rows.filter(isRug).length,entryHours:hourly(rows,'entryTime',isRug)};
}):[];
const report={checkedAtWib:wib(snapshot.endMs),allFlashStartWib:wib(Math.min(...trades.map(t=>t.entryTime))),
 adaptiveStartWib:wib(Math.min(...adaptive.map(t=>t.entryTime))),flashLaneExecutions:trades.length,
 distinctTradedMints:tokens.length,mintsWithAnyRecordedRug:tokens.filter(t=>t.rug).length,
 adaptiveTrades:adaptive.length,adaptiveRugs:adaptive.filter(isRug).length,
 allUniqueMintEntryHours:allEntry,adaptiveEntryHours:adaptiveEntry,adaptiveExitHours:adaptiveExit,
 allUniqueMintRugExitHours:hourly(tokens.filter(t=>t.rug),'rugExitTime',()=>true),
 perLane:Object.fromEntries(['lane1','lane2','lane3','lane4','lane5'].map(lane=>[lane,hourly(trades.filter(t=>t.laneId===lane),'entryTime',isRug)])),
 guardActivationMs:activation,guardSplit,
 limitations:[
 'A rug is an original recorded loss <=-99%; profitable exits before a later pool drain are not labeled rugs here.',
 'All-lane mint statistics count each mint once. A mint is rug-labeled if at least one Flash lane recorded such a loss.',
 'Entry-hour proportions describe observed traded cohorts, not future probabilities or all tokens launched in that hour.',
 'Exit hours are bot record times, not separately verified on-chain LP-removal timestamps.',
 'Historical policies, guard activation, market changes, selected entries and incomplete daily trading coverage confound time-of-day comparisons.',
 'Dates with no recorded trades are not treated as zero-risk exposure. Multiple losses in one burst are not independent observations.',
 'Canonical current/archive ledger priority and mint+lane+entryTime deduplication are inherited from storedFlashTrades; prior corrected records take priority over older backup variants.',
 'No trading policy or time-of-day entry restriction was changed.'
 ],
 snapshotSha256:crypto.createHash('sha256').update(raw).digest('hex'),
 scriptSha256:crypto.createHash('sha256').update(fs.readFileSync(new URL(import.meta.url))).digest('hex')};
fs.mkdirSync(outputDir,{recursive:true});
fs.writeFileSync(path.join(outputDir,'rugpull-hours.json'),JSON.stringify(report,null,2));
const flat=[...allEntry.map(r=>({scope:'ALL_FLASH_UNIQUE_MINT_ENTRY',...r})),...adaptiveEntry.map(r=>({scope:'ADAPTIVE_ENTRY',...r})),...adaptiveExit.map(r=>({scope:'ADAPTIVE_EXIT',...r}))];
const columns=['scope','hourWib','label','total','rugs','ratePct','observedDays','rugDays'];
fs.writeFileSync(path.join(outputDir,'rugpull-hours.csv'),columns.join(',')+'\n'+flat.map(r=>columns.map(k=>JSON.stringify(r[k])).join(',')).join('\n')+'\n');
console.log(JSON.stringify({checkedAtWib:report.checkedAtWib,flashExecutions:trades.length,uniqueMints:tokens.length,adaptiveTrades:adaptive.length,adaptiveRugs:report.adaptiveRugs,
 allTop:allEntry.filter(r=>r.total>=10).sort((a,b)=>b.ratePct-a.ratePct).slice(0,6).map(({byDate,wilson95Pct,...r})=>r),
 adaptiveTop:adaptiveEntry.filter(r=>r.total>=10).sort((a,b)=>b.ratePct-a.ratePct).slice(0,6).map(({byDate,wilson95Pct,...r})=>r)},null,2));
