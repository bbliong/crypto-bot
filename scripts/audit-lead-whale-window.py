#!/usr/bin/env python3
"""Reproduce the 2026-11-30 22:00 WIB /x wallet-sale audit from primary RPC response snapshots."""
import json,pathlib,collections,datetime,csv,re,bisect,argparse,hashlib
parser=argparse.ArgumentParser(description='Read-only audit of two tracked wallets against a fixed token/trade snapshot. No trading or RPC mutations.')
parser.add_argument('input_dir',type=pathlib.Path,help='Directory containing cohort.json, coverage.json, selected-sigs.json, journal-mints.json, removal-verification.json, and raw tx/*.json')
parser.add_argument('output_dir',type=pathlib.Path)
args=parser.parse_args();D=args.input_dir;OUT=args.output_dir;OUT.mkdir(parents=True,exist_ok=True)
c=json.load(open(D/'cohort.json'));
selected=json.load(open(D/'selected-sigs.json'));expected={s['signature']for s in selected}
actual={p.stem for p in (D/'tx').glob('*.json')}
assert expected<=actual, f'Missing {len(expected-actual)} wallet transactions; do not treat missing data as zero sells'
assert all(x['paginationComplete']for x in json.load(open(D/'coverage.json'))), 'Incomplete wallet pagination'
journal=json.load(open(D/'journal-mints.json'));
Z=datetime.timezone(datetime.timedelta(hours=7));fmt=lambda ms:datetime.datetime.fromtimestamp(ms/1000,Z).strftime('%Y-%m-%d %H:%M:%S')
LEAD='F393sG5z8sjAWMTehMnpPizNKfkTYMoieXuYQRwrXyUk';WHALE='3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34';WSOL='So11111111111111111111111111111111111111112';STABLE={'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v','Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'}
tokens={}
for t in c['shadows']+c['trades']:
 m=t['mint'];r=tokens.setdefault(m,{'mint':m,'trades':[],'shadows':[],'events':[]})
 r['trades' if 'laneId'in t else 'shadows'].append(t)
walletTx=collections.Counter();errors=[];complexTx=[]
for f in (D/'tx').glob('*.json'):
 tx=json.load(open(f));meta=tx.get('meta') or {}
 if meta.get('err'):continue
 ts=(tx.get('blockTime')or 0)*1000
 if not c['startMs']<=ts<=c['endMs']:continue
 keys=[x if isinstance(x,str) else x['pubkey'] for x in tx['transaction']['message']['accountKeys']]
 for wallet in [LEAD,WHALE]:
  if wallet not in keys:continue
  i=keys.index(wallet);pre=collections.defaultdict(float);post=collections.defaultdict(float)
  for name,target in [('preTokenBalances',pre),('postTokenBalances',post)]:
   for b in meta.get(name,[]):
    if b.get('owner')==wallet:target[b['mint']]+=int(b['uiTokenAmount']['amount'])/(10**b['uiTokenAmount']['decimals'])
  ds=(meta['postBalances'][i]-meta['preBalances'][i]+(meta.get('fee',0)if i==0 else 0))/1e9+post[WSOL]-pre[WSOL]
  mints=[m for m in set(pre)|set(post) if m!=WSOL and m not in STABLE and abs(post[m]-pre[m])>1e-6]
  logs=' '.join(meta.get('logMessages')or[])
  remove=bool(re.search(r'Instruction: (?:RemoveAllLiquidity|RemoveLiquidity|Withdraw|DecreaseLiquidity)',logs,re.I))
  swap=bool(re.search(r'Instruction: (?:Swap|Buy|Sell|Route|SharedAccountsRoute)',logs,re.I))
  walletTx[wallet]+=1
  if len(mints)>1:complexTx.append(f.stem)
  for mint in mints:
   if mint not in tokens:continue
   dt=post[mint]-pre[mint]
   action='SELL' if dt<0 and ds>0 and swap and not remove else 'BUY' if dt>0 and ds<0 and swap and not remove else 'OTHER'
   e={'signature':f.stem,'timeMs':ts,'timeWib':fmt(ts),'slot':tx['slot'],'wallet':wallet,'role':'LEAD' if wallet==LEAD else 'WHALE','action':action,'netSol':round(ds,9),'solAmount':round(abs(ds),9),'tokenDelta':dt,'tokenPre':pre[mint],'tokenPost':post[mint],'fractionSold':-dt/pre[mint] if dt<0 and pre[mint] else None,'multipleMints':len(mints)>1,'swapLog':swap,'removeLog':remove}
   tokens[mint]['events'].append(e)
summary=[]
for mint,r in tokens.items():
 tr=r['trades'];sh=r['shadows'];l5=next((t for t in tr if t['laneId']=='lane5'),None)
 r['symbol']=next((x.get('symbol')for x in (tr[::-1]+sh)if x.get('symbol')and x['symbol']!='SYNDICATE'),'SYNDICATE')
 r['poolMs']=min([x['poolCreatedAtMs']for x in sh if x.get('poolCreatedAtMs')]or[x['entryTime']for x in tr]);r['poolMs']=journal.get('poolMsEstimate',{}).get(mint,r['poolMs']);r['timeWib']=fmt(r['poolMs'])
 r['lane5Pnl']=l5['pnlPercent'] if l5 else None;r['lane5Reason']=l5['exitReason']if l5 else None;r['lane5EntryMs']=l5['entryTime']if l5 else None;r['lane5ExitMs']=l5['exitTime']if l5 else None
 r['outcome']='BOT_RUG_100' if l5 and l5['pnlPercent']<=-99 else 'BOT_WIN' if l5 and l5['pnlPercent']>0 else 'BOT_LOSS' if l5 else 'REJECTED'
 # A missing AMM route is insufficient evidence of actual liquidity withdrawal.
 removes=[x['poolCreatedAtMs']+x['removedAtSec']*1000 for x in sh if x.get('removedAtSec')is not None and x.get('endReason') in ['LP_REMOVED','REMOVED_DURING_GATE']]
 if l5 and ('EMERGENCY_LP_REMOVE'in l5['exitReason']or'DEV_EARLY_REMOVE'in l5['exitReason']):removes.append(l5['exitTime'])
 r['removeMs']=min(removes)if removes else None;r['removeWib']=fmt(r['removeMs'])if r['removeMs']else None;r['shadowEnd']=','.join(x['endReason']for x in sh)
 points=[]
 for t in tr:
  for p in t.get('priceSnapshots',[]):
   if p.get('priceUsd',0)>0:points.append((t['entryTime']+p['sec']*1000,p['priceUsd']))
 for s in sh:
  for p in s.get('priceSnapshots',[])+s.get('ammSnapshots',[]):
   if p.get('priceUsd',0)>0:points.append((s['poolCreatedAtMs']+p['sec']*1000,p['priceUsd']))
 points=sorted(set(points));peak=max(points,key=lambda p:p[1])if points else None;r['observedPeakMs']=peak[0]if peak else None
 for e in r['events']:
  e['secondsBeforeRemove']=(r['removeMs']-e['timeMs'])/1000 if r['removeMs']else None;e['secondsBeforeBotExit']=(l5['exitTime']-e['timeMs'])/1000 if l5 else None;e['secondsSincePool']=(e['timeMs']-r['poolMs'])/1000
  # Last observed positive market price at or before event; no interpolation/lookahead.
  idx=bisect.bisect_right(points,(e['timeMs'],float('inf')))-1
  e['lastPrice']=points[idx][1]if idx>=0 else None;e['priceAgeSeconds']=(e['timeMs']-points[idx][0])/1000 if idx>=0 else None
  e['returnAtSignalPct']=(e['lastPrice']/l5['entryPriceUsd']-1)*100 if l5 and e['lastPrice']else None
  future=[p[1]for p in points if e['timeMs']<p[0]<=e['timeMs']+60000]
  e['maxNext60sPct']=(max(future)/e['lastPrice']-1)*100 if future and e['lastPrice']else None
 sells=sorted([e for e in r['events']if e['action']=='SELL' and not e['multipleMints']],key=lambda e:(e['timeMs'],e['slot'],e['signature']))
 r['events'].sort(key=lambda e:(e['timeMs'],e['slot'],e['signature']))
 r['sellCount']=len(sells);r['maxSellSol']=max([e['solAmount']for e in sells]or[0]);r['maxLeadSellSol']=max([e['solAmount']for e in sells if e['role']=='LEAD']or[0]);r['maxWhaleSellSol']=max([e['solAmount']for e in sells if e['role']=='WHALE']or[0]);r['largeSells']=[e for e in sells if e['solAmount']>=10]
 r['largeBeforeRemove']=[e for e in r['largeSells']if r['removeMs']and e['timeMs']<r['removeMs']]
 r['largeDuringBot']=[e for e in r['largeSells']if l5 and l5['entryTime']<=e['timeMs']<l5['exitTime']]
 summary.append({k:r[k]for k in ['mint','symbol','timeWib','outcome','lane5Pnl','lane5Reason','removeWib','shadowEnd','sellCount','maxSellSol','maxLeadSellSol','maxWhaleSellSol']}|{'largeCount':len(r['largeSells']),'largeBeforeRemove':len(r['largeBeforeRemove']),'largeDuringBot':len(r['largeDuringBot'])})
summary.sort(key=lambda r:r['timeWib'])
report={'startWib':fmt(c['startMs']),'endWib':fmt(c['endMs']),'coverage':json.load(open(D/'coverage.json')),'rawTransactionsFetched':len(list((D/'tx').glob('*.json'))),'walletTxInWindow':dict(walletTx),'complexTransactions':len(set(complexTx)),'summary':summary,'tokens':tokens}
verification=json.load(open(D/'removal-verification.json'))
assert len(verification)==sum(r['removeMs'] is not None for r in tokens.values())
assert all(v.get('found') for v in verification), 'Missing on-chain removal evidence'
report['removalVerification']=verification
report['cohortDefinition']={
 'source':'Flash Syndicate /x only; all 84 mints in RPC mint-trigger journal, plus fixed trades/shadows snapshot',
 'wallets':{'LEAD':LEAD,'WHALE':WHALE},
 'largeSaleSol':10,
 'winDefinition':'Lane 5 recorded pnlPercent > 0; all 42 Lane 5 trades are paper/dry-run',
 'rugTradeDefinition':'Lane 5 recorded pnlPercent <= -99, confirmed with on-chain liquidity-removal instructions',
 'saleDefinition':'Target token decreases and fee-adjusted native SOL plus WSOL increases, with a swap/buy/sell instruction in logs; exclude liquidity operations and multi-mint netting',
 'comparisonWindow':'Entry inclusive to recorded bot exit exclusive; compares sales while an actual paper position was open',
 'limitations':[
  'Same-second ordering cannot be inferred from blockTime alone; known removal slots are retained.',
  'No AMM route alone is not evidence of a rugpull.',
  'LP withdrawal and bot profit are overlapping outcomes; withdrawing from one pool does not prove all trading has permanently stopped.',
  'Shadow observation ends after ten minutes or tab reload; absence of recorded LP removal is not proof of safety.',
  'Prices at a signal are earlier market observations, not executable exit quotes; no counterfactual profit is claimed.',
  'Native/WSOL net change can include rent and other transfers in the same transaction; interpreted as net SOL, not exact gross swap proceeds.',
  'Only the two identified tracked wallets are tested; unknown whales are not included.',
  'This is one retrospective window and does not establish future predictive performance.'
 ]}
assert set(journal['detectedMs'])==set(tokens), 'Journal inventory mismatch'
assert len([t for t in c['trades']if t['laneId']=='lane5'])==42
assert all(t.get('dryRun') and not t.get('isRealTrade') for t in c['trades']if t['laneId']=='lane5')
metrics=[]
for threshold in [5,10,15,20,30,50]:
 for outcome in ['BOT_RUG_100','BOT_WIN','BOT_LOSS','REJECTED']:
  cohort=[r for r in tokens.values()if r['outcome']==outcome]
  def sales(r):return [e for e in r['events']if e['action']=='SELL'and not e['multipleMints']and e['solAmount']>=threshold]
  metrics.append({'thresholdSol':threshold,'outcome':outcome,'tokens':len(cohort),
   'anywhereInWindow':sum(bool(sales(r)) for r in cohort),
   'duringBotPosition':sum(any(r['lane5EntryMs']<=e['timeMs']<r['lane5ExitMs']for e in sales(r))for r in cohort if r['lane5EntryMs']),
   'beforeObservedLpRemoval':sum(any(e['timeMs']<r['removeMs'] for e in sales(r))for r in cohort if r['removeMs'])})
report['thresholdMetrics']=metrics
for row in summary:
 r=tokens[row['mint']]
 during=[e for e in r['events']if e['action']=='SELL'and not e['multipleMints']and r['lane5EntryMs'] and r['lane5EntryMs']<=e['timeMs']<r['lane5ExitMs']]
 before=[e for e in r['events']if e['action']=='SELL'and not e['multipleMints']and r['removeMs'] and e['timeMs']<r['removeMs']]
 biggest=max(before,key=lambda e:e['solAmount'])if before else None
 row['maxSellDuringBotSol']=max([e['solAmount']for e in during]or[0])
 row['maxSellBeforeLpSol']=biggest['solAmount']if biggest else None
 row['secondsLargestSellBeforeLp']=biggest['secondsBeforeRemove']if biggest else None
 row['biggestPreLpSaleSignature']=biggest['signature']if biggest else None
 row['maxObservedPriceAgeWarning']='No executable quote; consult per-event priceAgeSeconds'
 # Preserve the original snapshot and raw response hashes in a compact provenance manifest.
for r in tokens.values():
 r['trades']=[{k:v for k,v in t.items()if k!='priceSnapshots'}for t in r['trades']]
 r['shadows']=[{k:v for k,v in s.items()if k not in ['priceSnapshots','ammSnapshots']}for s in r['shadows']]
report['provenance']={'inputDirectory':str(D),'rpcEndpoint':'https://solana-rpc.publicnode.com',
 'sourceFilesSha256':{name:hashlib.sha256((D/name).read_bytes()).hexdigest()for name in ['cohort.json','coverage.json','selected-sigs.json','journal-mints.json','removal-verification.json']},
 'transactionResponsesSha256':{p.stem:hashlib.sha256(p.read_bytes()).hexdigest()for p in sorted((D/'tx').glob('*.json'))},
 'rawWalletSignatures':sorted(expected),
 'reproduce':f'python3 scripts/audit-lead-whale-window.py {D} <output_directory>'}
(OUT/'lead-whale-audit.json').write_text(json.dumps(report,ensure_ascii=False,indent=2))
with open(OUT/'all-tokens.csv','w',newline='')as f:
 w=csv.DictWriter(f,fieldnames=list(summary[0]),lineterminator='\n');w.writeheader();w.writerows(summary)
with open(OUT/'all-wallet-sales.csv','w',newline='')as f:
 columns=['mint','symbol','outcome','signature','timeWib','wallet','role','solAmount','tokenDelta','tokenPre','tokenPost','fractionSold','multipleMints','secondsBeforeRemove','secondsBeforeBotExit']
 w=csv.DictWriter(f,fieldnames=columns,lineterminator='\n');w.writeheader()
 for mint,r in tokens.items():
  for e in r['events']:
   if e['action']=='SELL':w.writerow({k:({'mint':mint,'symbol':r['symbol'],'outcome':r['outcome']}|e).get(k)for k in columns})
print(json.dumps({'startWib':report['startWib'],'endWib':report['endWib'],'mints':len(tokens),'transactions':len(expected),'onChainRemovalEvidence':len(verification),'outcomes':dict(collections.Counter(r['outcome']for r in tokens.values())),'thresholdMetrics':metrics},ensure_ascii=False,indent=2))
