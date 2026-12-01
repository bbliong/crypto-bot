#!/usr/bin/env python3
"""Research sensitivity for the four residual paper rug losses."""
import json,pathlib,re,collections,argparse,hashlib
parser=argparse.ArgumentParser(description='Offline first-small-sale exit sensitivity across all 42 frozen paper trades; no worker or policy writes.')
parser.add_argument('audit_dir',type=pathlib.Path)
parser.add_argument('journal',type=pathlib.Path)
parser.add_argument('output_json',type=pathlib.Path)
args=parser.parse_args();P=args.audit_dir;A=json.load(open(P/'lead-whale-audit.json'));T=json.load(open(P/'paper-price-snapshot.json'))['trades'];ws={s['signature']:s['receivedAtMs']for s in json.load(open(P/'observed-whale-signals.json'))};buys_rx={s['signature']:s['receivedAtMs']for s in json.load(open(P/'observed-whale-buy-receipts.json'))};sales=[e for r in A['tokens'].values()for e in r['events']if e['role']=='WHALE'and e['action']=='SELL'];idx=collections.defaultdict(list)
for e in sales:idx[e['signature'][:16]].append(e['signature'])
rpc={}
for line in open(args.journal):
 if not any(k in line for k in ['[SOLANA RPC TRIGGER]','[BUNDLER RACE TRACKER]']):continue
 m=re.search(r'Sig: ([1-9A-HJ-NP-Za-km-z]+)\.\.\.',line)
 if m and len(idx.get(m[1][:16],[]))==1:rpc.setdefault(idx[m[1][:16]][0],float(line.split()[0])*1000)
receipts={s:(ws[s]if s in ws else rpc[s]+1000)for s in set(ws)|set(rpc)}
configs=[(1,0),(1.5,0),(5,0),(10,0),(1,15),(1.5,15),(5,15),(10,15)];out=[]
for threshold,wait in configs:
 rows=[]
 for t in T:
  events=sorted(A['tokens'][t['mint']]['events'],key=lambda e:(e['timeMs'],e['slot']));bs=[e for e in events if e['role']=='WHALE'and e['action']=='BUY'];initial=bs[0]['solAmount']if bs else None
  eligible=[e for e in events if e['role']=='WHALE'and e['action']=='SELL'and not e['multipleMints']and e['solAmount']>=threshold and t['entryTime']<=e['timeMs']<t['exitTime'] and e['signature']in receipts and t['entryTime']<=receipts[e['signature']]<t['exitTime']]
  new=t['pnlPercent'];reason='NO_SIGNAL';signal=None;decision=None;rebuy=None
  if eligible:
   signal=min(eligible,key=lambda e:receipts[e['signature']]);decision=receipts[signal['signature']]+wait*1000
   rebuy=sum(e['solAmount']for e in bs if e['timeMs']>signal['timeMs'] and e['signature']in buys_rx and buys_rx[e['signature']]+1000<=decision)
   if decision>=t['exitTime']:reason='ORIGINAL_EXIT_EARLIER'
   elif wait and rebuy>=initial*.01:reason='REBUY_CANCELLED'
   else:
    pts=[s for s in t['priceSnapshots']if s['source']=='AMM'and decision<=t['entryTime']+s['sec']*1000 and t['entryTime']+(s['sec']+1)*1000<t['exitTime']]
    if pts:
     p=min(pts,key=lambda p:p['sec']);new=(p['priceUsd']/t['entryPriceUsd']-1)*100;reason='EARLY_EXIT'
    else:reason='NO_EARLIER_QUOTE'
  rows.append({'mint':t['mint'],'symbol':t['symbol'],'oldPnlPct':t['pnlPercent'],'newPnlPct':new,'reason':reason,'decisionMs':decision,'observedRebuySol':rebuy,'signalSol':signal['solAmount']if signal else None,'signalReceiptMs':receipts[signal['signature']]if signal else None})
 summary={'thresholdSol':threshold,'waitSeconds':wait,'wins':sum(r['newPnlPct']>0 for r in rows),'rugLosses':sum(r['newPnlPct']<=-99 for r in rows),'profitUsd':sum(r['newPnlPct']*.005 for r in rows),'rows':rows};out.append(summary)
 targets=[r for r in rows if r['mint'].startswith(('ghYNG3Lh','2qemG2ii','9W8vGLqm','46t3dB68'))]
 print(threshold,wait,'wins',summary['wins'],'rugs',summary['rugLosses'],'USD',round(summary['profitUsd'],4),'targets',[(r['mint'][:8],round(r['newPnlPct'],2),r['reason'])for r in targets])
args.output_json.write_text(json.dumps({'method':'Additional first-sale exit. >=5 SOL uses observed WS sale receipt when present; smaller trades use first RPC notification plus 1s decoding allowance. Positive AMM quote starts after decision and at least 1s before original exit. Original TP/SL preserved. Rebuy wait variants require >=1% initial whale capital; no fresh validation.','limitations':['Only the first qualifying post-entry sale is tested per trade. In waiting variants, cancellation does not re-arm a later sale; results are not a production design.', 'Historical AMM quote estimates only; one-second allowance before original exit is required. RPC notifications for smaller trades include an assumed one-second decoding allowance.', 'All thresholds are retrospective sensitivity checks, not freshly validated rules.'], 'journalSha256':hashlib.sha256(args.journal.read_bytes()).hexdigest(),'baselineOriginalUsd':1.1798,'rows':out},indent=2))
