#!/usr/bin/env python3
"""Read-only forensic analysis of whale capital, known bundlers, other wallets and LP withdrawal."""
import json,pathlib,collections,re,statistics,math,argparse,csv,hashlib
parser=argparse.ArgumentParser(description='Analyze retrospective pool flows around whale sales, with frozen wallet classification and primary RPC response snapshots.')
parser.add_argument('flow_dir',type=pathlib.Path)
parser.add_argument('wallet_audit_dir',type=pathlib.Path)
parser.add_argument('baseline_json',type=pathlib.Path)
parser.add_argument('output_dir',type=pathlib.Path)
args=parser.parse_args();D=args.flow_dir;OLD=args.wallet_audit_dir;OUT=args.output_dir;OUT.mkdir(parents=True,exist_ok=True)
manifest=json.load(open(D/'manifest.json'));A=json.load(open(args.baseline_json))
assert all(c['paginationComplete']for c in manifest), 'Incomplete pool signature pagination'
WSOL='So11111111111111111111111111111111111111112';WHALE='3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34';LEAD='F393sG5z8sjAWMTehMnpPizNKfkTYMoieXuYQRwrXyUk';PUMP='pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA'
S=json.load(open(D/'classification-snapshot.json'));bundlers={w['addr']for w in S.get('bundlers',[])};devs={w['addr']for w in S.get('devs',[])};relayers={w['addr']for w in S.get('relayers',[])}
code=S['workerSource'];staticBundlers=set(re.findall(r"addr: '([^']+)'.*?role: 'BUNDLER'",code));staticDevs=set(re.findall(r"addr: '([^']+)'.*?role: 'DEV'",code));bundlers|=staticBundlers;devs|=staticDevs
MEV={'cocoEeheHDDSMmqdH5xJN3QN8ZQpYBQF8tBtTeNtkg4'};bundlers-=MEV
poolSet={c['pool']for c in manifest};events=[];coverage=[];liquidity=[];unknownTx=[]

def balance_map(rows):
 out=collections.defaultdict(float)
 for b in rows:
  amt=b['uiTokenAmount'];out[(b.get('owner',''),b['mint'])]+=int(amt['amount'])/10**amt['decimals']
 return out

def role(wallet,lp_signers):
 if wallet==WHALE:return 'WHALE'
 if wallet==LEAD:return 'LEAD'
 if wallet in devs or wallet in lp_signers:return 'DEV_LP_CONTROLLER'
 if wallet in MEV:return 'OTHER_KNOWN_MEV'
 if wallet in bundlers:return 'KNOWN_BUNDLER'
 if wallet in relayers:return 'KNOWN_RELAYER'
 return 'OTHER_UNCLASSIFIED'

# Obtain all known pool withdrawals from both old evidence and newly fetched cases.
rawpaths={p.stem:p for p in (OLD/'removal-tx').glob('*.json')}
rawpaths.update({p.stem:p for p in (D/'tx').glob('*.json')})
for sig,path in rawpaths.items():
 t=json.load(open(path));m=t.get('meta')or{}
 if m.get('err'):continue
 logs=' '.join(m.get('logMessages')or[])
 if not re.search(r'Instruction: (Withdraw|RemoveAllLiquidity|RemoveLiquidity)',logs):continue
 pre=balance_map(m.get('preTokenBalances',[]));post=balance_map(m.get('postTokenBalances',[]));keys=[k if isinstance(k,str)else k['pubkey']for k in t['transaction']['message']['accountKeys']]
 for c in manifest:
  pool=c['pool'];v0=pre[(pool,WSOL)];v1=post[(pool,WSOL)]
  if v0>1 and v1<v0 and c['removeMs'] and abs(t['blockTime']*1000-c['removeMs'])<10000:
   liquidity.append({'mint':c['mint'],'pool':pool,'signature':sig,'blockTimeMs':t['blockTime']*1000,'slot':t['slot'],'signer':keys[0],'preSolReserve':v0,'postSolReserve':v1,'withdrawnSol':v0-v1,'removedFraction':(v0-v1)/v0,'program':PUMP if PUMP in logs else'OTHER'})
lps={r['signer']for r in liquidity}
for c in manifest:
 n=0;missing=[];nontrades=collections.Counter()
 for s in c['selected']:
  path=D/'tx'/(s['signature']+'.json')
  if not path.exists():missing.append(s['signature']);continue
  n+=1;t=json.load(open(path));m=t['meta'];pre=balance_map(m.get('preTokenBalances',[]));post=balance_map(m.get('postTokenBalances',[]));logs=' '.join(m.get('logMessages')or[])
  if m.get('err'):nontrades['failed']+=1;continue
  pool=c['pool'];mint=c['mint'];dq=post[(pool,WSOL)]-pre[(pool,WSOL)];dt=post[(pool,mint)]-pre[(pool,mint)]
  if re.search(r'Instruction: (Withdraw|RemoveAllLiquidity|RemoveLiquidity|Deposit|CreatePool)',logs):nontrades['liquidity_or_create']+=1;continue
  if dq*dt>=0 or abs(dq)<1e-6:nontrades['roundtrip_or_no_direction']+=1;continue
  action='BUY'if dq>0 else'SELL'
  owners={o for o,m in set(pre)|set(post)if m==mint and o!=pool};deltas=[(o,post[(o,mint)]-pre[(o,mint)])for o in owners]
  candidates=[(o,d)for o,d in deltas if d*dt<0 and o not in poolSet]
  if not candidates:nontrades['no_attributable_owner']+=1;continue
  maker,td=max(candidates,key=lambda p:abs(p[1]));fraction=abs(td/dt)
  ev={'mint':mint,'symbol':A['tokens'][mint]['symbol'],'outcome':c['outcome'],'pool':pool,'signature':s['signature'],'timeMs':t['blockTime']*1000,'slot':t['slot'],'action':action,'sol':abs(dq),'poolSolDelta':dq,'poolTokenDelta':dt,'poolSolBefore':pre[(pool,WSOL)],'poolSolAfter':post[(pool,WSOL)],'maker':maker,'role':role(maker,lps),'makerTokenDelta':td,'fractionOfPoolTokenDelta':fraction,'makerTokenBefore':pre[(maker,mint)],'makerTokenAfter':post[(maker,mint)],'staticBundler':maker in staticBundlers,'currentHierarchyBundler':maker in {w['addr']for w in S.get('bundlers',[])}}
  ev['secondsFromAnchor']=(ev['timeMs']-c['anchorMs'])/1000
  if not .9<=fraction<=1.1:ev['role']='ROUTED_OR_AMBIGUOUS'
  events.append(ev)
 coverage.append({'mint':c['mint'],'selected':len(c['selected']),'fetched':n,'missing':len(missing),'nonTradeReasons':dict(nontrades)})

summaries=[]
for c in manifest:
 es=[e for e in events if e['mint']==c['mint']];grouped={}
 for window,lo,hi in [('PRE15',-15,-1),('POST10',1,10),('POST30',1,30),('ALL_WINDOW',-10000,10000)]:
  grouped[window]={}
  for label in ['WHALE','LEAD','DEV_LP_CONTROLLER','KNOWN_BUNDLER','OTHER_KNOWN_MEV','KNOWN_RELAYER','OTHER_UNCLASSIFIED','ROUTED_OR_AMBIGUOUS']:
   selected=[e for e in es if lo<=e['secondsFromAnchor']<=hi and e['role']==label];buy=[e for e in selected if e['action']=='BUY'];sell=[e for e in selected if e['action']=='SELL'];grouped[window][label]={'buySol':sum(e['sol']for e in buy),'sellSol':sum(e['sol']for e in sell),'netSol':sum(e['poolSolDelta']for e in selected),'buyTx':len(buy),'sellTx':len(sell),'uniqueBuyers':len({e['maker']for e in buy}),'uniqueSellers':len({e['maker']for e in sell})}
 summaries.append({**c,'selected':len(c['selected']),'flowWindows':grouped,'swapsAnalyzed':len(es),'uniqueWallets':len({e['maker']for e in es})})
report={'coverage':coverage,'liquidityWithdrawals':liquidity,'summaries':summaries,'events':events,'classification':{'knownBundlers':sorted(bundlers),'staticBundlers':sorted(staticBundlers),'knownDevs':sorted(devs),'knownMev':sorted(MEV)},'snapshotHierarchyUpdatedAt':S.get('updatedAtMs')}

assert len(manifest)==14 and len({c['mint']for c in manifest})==14
assert all(c['missing']==0 and c['fetched']==c['selected'] for c in coverage), 'Missing transactions; do not turn missing observations into zero flow'
assert sum(c['fetched']for c in coverage)==5424
assert len(events)+sum(sum(c['nonTradeReasons'].values())for c in coverage)==5424
entry_metrics=json.load(open(D/'entry-metrics.json'))
assert len(entry_metrics)==42
funding_paths=json.load(open(D/'funding-paths.json'))
assert len(funding_paths)==8 and all(p['lpSignerMatchesFundingSource'] for p in funding_paths)
rug_mints={c['mint']for c in manifest if c['outcome']=='BOT_RUG_100'}
for mint in rug_mints:
 withdrawals=[v for v in liquidity if v['mint']==mint]
 assert withdrawals and max(v['removedFraction']for v in withdrawals)>.999999
 for v in withdrawals:
  assert v['postSolReserve']<1e-7
report['scope']={'baselineStartWib':A['startWib'],'baselineEndWib':A['endWib'],
 'baselineTrades':42,'deepCases':14,'rugCases':8,'selectedWinningControls':6,
 'controlSelection':'SLOP/GPU/geeg family examples plus FTCG and ISHI-GO, chosen descriptively, not a random sample.',
 'windows':'15 seconds before to 30 seconds after the first >=5 SOL whale sale. Three rugs without a >=5 SOL sale use their last 30 seconds; two winning geeg controls without a >=5 SOL sale use the first small sale. Rug windows stop at LP removal +2 seconds.',
 'classificationCapturedAt':S['capturedAt'],
 'limitations':[
  'Known bundler labels are retrospective project-watchlist membership captured after the trading window, not contemporaneous GMGN tags or proof of common ownership.',
  'Other/unclassified wallets can include humans, unrelated bots, arbitrage, or undiscovered affiliates; they are not verified retail humans.',
  'Pool SOL reserve changes measure net flow into/out of this pool, with swap fees; they are not trader wallet PnL.',
  'Transactions with non-unit attribution of token flow are retained as ROUTED_OR_AMBIGUOUS rather than assigned to a trader group.',
  'Atomic roundtrips and liquidity operations are excluded from directional swap statistics.',
  'Same-second transactions are omitted from pre/post comparisons because blockTime does not reveal exact intra-second ordering.',
  'Pre/post durations differ for early LP removal and no-large-sale cases; summaries are descriptive and should not be treated as a validated classifier.',
  'A single selected retrospective sample does not prove causation between bundler counts, sale size, or future rugpulls.'
 ]}
report['entryMetrics42']=entry_metrics
report['fundingPaths8Rugs']=funding_paths
# Exploratory correlation uses only equal pre-sale windows and genuine >=5 SOL anchors.
def pearson(xs,ys):
 mx=statistics.mean(xs);my=statistics.mean(ys)
 den=math.sqrt(sum((x-mx)**2 for x in xs)*sum((y-my)**2 for y in ys))
 return sum((x-mx)*(y-my)for x,y in zip(xs,ys))/den if den else None
sale_cases=[c for c in summaries if c['anchorType']=='FIRST_WHALE_SALE_GE5']
xs=[c['flowWindows']['PRE15']['KNOWN_BUNDLER']['uniqueBuyers']for c in sale_cases]
ys=[c['anchorSol']for c in sale_cases]
report['exploratoryCorrelation']={'n':len(sale_cases),'metric':'Unique known-bundler buyers 15..1 seconds before sale versus first single whale sale >=5 SOL',
 'pearsonSaleSol':pearson(xs,ys),
 'pearsonSaleDividedByInitialWhaleBuy':pearson(xs,[c['anchorSol']/c['firstWhaleBuySol']for c in sale_cases]),
 'warning':'Small outcome-selected sample; most sales are near 10 SOL, with one larger 85-SOL-capital case. Not evidence for a predictive entry/exit rule.'}
report['provenance']={'primaryRpc':'https://solana-rpc.publicnode.com',
 'inputHashes':{name:hashlib.sha256((D/name).read_bytes()).hexdigest()for name in ['manifest.json','entry-metrics.json','funding-paths.json','classification-snapshot.json']},
 'rawTransactionHashes':{p.stem:hashlib.sha256(p.read_bytes()).hexdigest()for p in sorted((D/'tx').glob('*.json'))},
 'rawResponseDirectory':str(D/'tx'),'baselineRawDirectory':str(OLD)}
(OUT/'rugpull-fund-flow-analysis.json').write_text(json.dumps(report,indent=2))
flowrows=[]
for c in summaries:
 r={'mint':c['mint'],'symbol':c['symbol'],'outcome':c['outcome'],'pool':c['pool'],
    'anchor_type':c['anchorType'],'anchor_sale_sol':c['anchorSol'],
    'window_seconds':(c['endMs']-c['startMs'])/1000,
    'post_window_available_seconds':min(30,(c['endMs']-c['anchorMs'])/1000),
    'swaps':c['swapsAnalyzed']}
 for period in ['ALL_WINDOW','PRE15','POST10','POST30']:
  for group in ['WHALE','KNOWN_BUNDLER','OTHER_UNCLASSIFIED','ROUTED_OR_AMBIGUOUS']:
   for key,value in c['flowWindows'][period][group].items():r[f'{period}_{group}_{key}']=value
 flowrows.append(r)
with (OUT/'rugpull-and-winning-pool-flows.csv').open('w',newline='')as f:
 w=csv.DictWriter(f,fieldnames=list(flowrows[0]),lineterminator='\n');w.writeheader();w.writerows(flowrows)
flat=[]
for r in entry_metrics:
 flat.append({k:v for k,v in r.items()if k!='gate'}|{f'entry_gate_{k}':v for k,v in r['gate'].items()if k not in ['mint','symbolAtEntry']})
with (OUT/'whale-capital-and-entry-metrics-42.csv').open('w',newline='')as f:
 w=csv.DictWriter(f,fieldnames=list(flat[0]),lineterminator='\n');w.writeheader();w.writerows(flat)
with (OUT/'classified-pool-swaps.csv').open('w',newline='')as f:
 w=csv.DictWriter(f,fieldnames=list(events[0]),lineterminator='\n');w.writeheader();w.writerows(events)
print(json.dumps({'poolTransactions':5424,'directionalSwaps':len(events),'rugPoolsVerified':len(rug_mints),
 'fundingAndLpSignerMatches':8,'exploratoryCorrelation':report['exploratoryCorrelation'],
 'classificationSizes':{k:len(v)for k,v in report['classification'].items()}},indent=2))
