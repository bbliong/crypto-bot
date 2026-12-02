#!/usr/bin/env python3
"""Read-only, reproducible audit of three supplied pool accounts and their trading pools."""
import argparse, collections, csv, datetime, hashlib, json, pathlib

WSOL = 'So11111111111111111111111111111111111111112'
WIB = datetime.timezone(datetime.timedelta(hours=7))
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('input', type=pathlib.Path)
parser.add_argument('output', type=pathlib.Path)
parser.add_argument('--raw-dir', action='append', required=True, type=pathlib.Path)
a = parser.parse_args()
I = json.loads(a.input.read_text())
used = {}

def load(sig):
    for directory in a.raw_dir:
        path = directory / (sig + '.json')
        if path.exists():
            data = path.read_bytes()
            t = json.loads(data)
            assert t['transaction']['signatures'][0] == sig, 'Response/signature mismatch'
            assert t.get('meta') is not None
            used[sig] = {'path': str(path), 'sha256': hashlib.sha256(data).hexdigest()}
            return t
    raise FileNotFoundError('Missing raw transaction: ' + sig)

def when(ts):
    return datetime.datetime.fromtimestamp(ts, WIB).isoformat()

def amount(t, side, owner, mint):
    return sum(int(b['uiTokenAmount']['amount']) / 10 ** b['uiTokenAmount']['decimals']
               for b in t['meta'].get(side + 'TokenBalances', [])
               if b.get('owner') == owner and b['mint'] == mint)

def instruction(t, name):
    return any(l == 'Program log: Instruction: ' + name for l in t['meta'].get('logMessages', []))

def price_before(case, ts):
    trade = case['paperTrade']
    points = [(trade['entryTime']/1000+p['sec'],p) for p in trade.get('priceSnapshots', [])
              if p.get('source','AMM') == 'AMM']
    shadow = case.get('shadow')
    if shadow:
        points += [(shadow['poolCreatedAtMs']/1000+p['sec'],p) for p in shadow.get('ammSnapshots', [])]
    eligible = [(time,p) for time,p in points if time < ts and p['priceUsd'] > 0]
    if not eligible:
        return None
    time,p = max(eligible, key=lambda x:x[0])
    return {'observedWib':when(time), 'ageSec':ts-time, 'priceUsd':p['priceUsd'],
            'grossReturnVsPaperEntryPct':100*(p['priceUsd']/trade['entryPriceUsd']-1),
            'executableQuoteAtSignal':False}

def withdrawal(case, sig):
    t = load(sig)
    assert not t['meta']['err']
    assert instruction(t,'Withdraw')
    before = amount(t,'pre',case['pool'],WSOL)
    after = amount(t,'post',case['pool'],WSOL)
    assert before > after >= 0
    signers = [k['pubkey'] for k in t['transaction']['message']['accountKeys'] if k.get('signer')]
    return {'signature':sig, 'time':t['blockTime'], 'timeWib':when(t['blockTime']),
            'slot':t['slot'], 'signers':signers,'pool':case['pool'],
            'preSol':before,'postSol':after,'withdrawnSol':before-after,
            'removedPct':100*(1-after/before),
            'preTokenReserve':amount(t,'pre',case['pool'],case['mint']),
            'postTokenReserve':amount(t,'post',case['pool'],case['mint']),
            'observedPaperPrice':price_before(case,t['blockTime']) if 'paperTrade'in case else None}

results=[]
all_events=[]
for case in I['cases']:
    mint=case['mint']; genesis=load(case['initialGenesisSignature']); main=load(case['mainGenesisSignature'])
    assert not genesis['meta']['err'] and not main['meta']['err']
    assert instruction(main,'CreatePool')
    assert case['suppliedPool'] in [k['pubkey']for k in genesis['transaction']['message']['accountKeys']]
    assert instruction(genesis,'MigrationDammV2')
    assert amount(main,'post',case['pool'],mint)>0
    assert amount(main,'post',case['pool'],WSOL)>0
    drain=withdrawal(case,case['drainSignature'])
    assert drain['removedPct']>99.99 and case['creator'] in drain['signers']
    partial=[]
    for sig in case['liquidityScanSignatures']:
        row=withdrawal(case,sig)
        if row['time']<drain['time'] and row['removedPct']<99.99:
            row['secondsBeforeDrain']=drain['time']-row['time'];partial.append(row)
    events=[]
    wallet=I['wallets']['WHALE']
    for sig in case['whaleSignatures']:
        t=load(sig)
        if t['meta']['err'] or not genesis['blockTime']<=t['blockTime']<drain['time']:continue
        pre=amount(t,'pre',wallet,mint); post=amount(t,'post',wallet,mint); delta=post-pre
        if abs(delta)<1e-6:continue
        keys=[k['pubkey']for k in t['transaction']['message']['accountKeys']]
        assert wallet in keys
        idx=keys.index(wallet)
        net=(t['meta']['postBalances'][idx]-t['meta']['preBalances'][idx]+(t['meta']['fee']if idx==0 else 0))/1e9
        net+=amount(t,'post',wallet,WSOL)-amount(t,'pre',wallet,WSOL)
        liquidity=any(instruction(t,op)for op in ['Withdraw','Deposit','RemoveAllLiquidity','RemoveLiquidity'])
        action='SELL'if delta<0 and net>0 and not liquidity else 'BUY'if delta>0 and net<0 and not liquidity else 'OTHER'
        e={'mint':mint,'signature':sig,'time':t['blockTime'],'timeWib':when(t['blockTime']),'slot':t['slot'],
           'action':action,'walletNetSol':net,'tokenBefore':pre,'tokenAfter':post,'tokenDelta':delta,
           'soldPctOfPreBalance':-100*delta/pre if delta<0 and pre else None,
           'secondsBeforeDrain':drain['time']-t['blockTime'],
           'observedPaperPrice':price_before(case,t['blockTime'])}
        events.append(e)
    events.sort(key=lambda e:(e['time'],e['slot'],e['signature']))
    buys=[e for e in events if e['action']=='BUY'];sells=[e for e in events if e['action']=='SELL']
    assert buys and buys[0]['tokenBefore']==0
    initial=buys[0]['tokenAfter'];last=events[-1]
    # With a single owner account in each second, repeated same-second swaps may be ordered
    # arbitrarily; aggregate sums are order independent. Check terminal balance against flows.
    assert abs(sum(e['tokenDelta']for e in events)-last['tokenAfter'])<1e-3, 'Missing wallet balance transition'
    large=[e for e in sells if e['walletNetSol']>=10]
    first_large=large[0]if large else None
    main_duration=drain['time']-main['blockTime']
    landmarks=[]
    for age in [30,60,90,120]:
        deadline=main['blockTime']+age-1
        if deadline>=drain['time']:continue
        known=[e for e in events if e['time']<=deadline]
        landmarks.append({'mainPoolAgeSec':age,'observationDeadlineWib':when(deadline),
                          'netReductionVsInitialTokensPct':100*(1-sum(e['tokenDelta']for e in known)/initial),
                          'sellSolApprox':sum(e['walletNetSol']for e in known if e['action']=='SELL')})
    minted={}
    for group in main['meta'].get('innerInstructions',[]):
        for ix in group['instructions']:
            parsed=ix.get('parsed',{})
            if parsed.get('type')=='mintTo':
                info=parsed['info'];minted[info['mint']]=minted.get(info['mint'],0)+int(info['amount'])
    lp=[]
    for b in main['meta']['postTokenBalances']:
        if b.get('owner')==case['creator'] and b['mint'] in minted and b['mint']!=mint:
            lp.append({'mint':b['mint'],'creatorPctOfMintedLp':100*int(b['uiTokenAmount']['amount'])/minted[b['mint']],
                       'creatorPctStillHeldBeforeDrain':100*amount(load(case['drainSignature']),'pre',case['creator'],b['mint'])/(minted[b['mint']]/10**b['uiTokenAmount']['decimals'])})
    assert lp and all(abs(p['creatorPctOfMintedLp']-100)<1e-5 for p in lp)

    result={'mint':mint,'symbol':case['symbol'],'creator':case['creator'],
            'suppliedPool':case['suppliedPool'],'mainPool':case['pool'],
            'initialGenesisSignature':case['initialGenesisSignature'],'mainGenesisSignature':case['mainGenesisSignature'],
            'initialCreationWib':when(genesis['blockTime']),'mainCreationWib':when(main['blockTime']),
            'lifeFromInitialSec':drain['time']-genesis['blockTime'],'lifeFromMainSec':main_duration,
            'drain':drain,'creatorLpOwnership':lp,'whaleAtFixedAges':landmarks,'earlyPartialWithdrawals':partial,'liquidityCoverage':case['liquidityScanNote'],
            'whale':{'transactions':len(events),'buys':len(buys),'sells':len(sells),
                     'initialBuySolApprox':-buys[0]['walletNetSol'],'initialTokens':initial,
                     'totalBuySolApprox':-sum(e['walletNetSol']for e in buys),
                     'totalSellSolApprox':sum(e['walletNetSol']for e in sells),
                     'remainingTokensLastObserved':last['tokenAfter'],
                     'lastObservationWib':last['timeWib'],
                     'netReductionVsInitialTokensPct':100*(1-last['tokenAfter']/initial),
                     'grossTokensSoldPctOfAllBought':-100*sum(e['tokenDelta']for e in sells)/sum(e['tokenDelta']for e in buys),
                     'firstSaleGe10Sol':first_large,'largestSale':max(sells,key=lambda e:e['walletNetSol']) if sells else None},
            'leadSwapCountBeforeDrain':case.get('leadSwapCountBeforeDrain',0),
            'paper':{k:case['paperTrade'][k]for k in ['entryTime','exitTime','pnlPercent','exitReason','dryRun']},
            'lastObservedQuoteBeforeDrain':price_before(case,drain['time'])}
    if case.get('shadow'):result['shadow']={k:v for k,v in case['shadow'].items()if k not in ['ammSnapshots','priceSnapshots']}
    results.append(result);all_events+=events

third_creator=I['thirdCreatorSignaturesCoverage'];third_lead=I['thirdLeadSignaturesCoverage']
assert third_creator['oldestBlockTime']<third_creator['windowStart']
assert third_lead['oldestBlockTime']<third_lead['windowStart'] and not third_lead['selected']
third=results[2]
main_time=datetime.datetime.fromisoformat(third['mainCreationWib']).timestamp()
assert not [q for q in third_creator['selected']if not q['err'] and main_time<q['blockTime']<third['drain']['time']]
controls=[]
for case in I['controls']:
    rows=[withdrawal(case,sig)for sig in case['withdrawalSignatures']]
    assert all(r['time']*1000<=case['poolStartMs']+case['windowSec']*1000 for r in rows)
    controls.append({k:case[k]for k in ['mint','symbol','outcome','windowSec','sourceSelected']}|
                    {'partialWithdrawals':[r for r in rows if .1<r['removedPct']<99.99]})
control_counts={}
for label in sorted({c['outcome']for c in controls}):
    selected=[c for c in controls if c['outcome']==label]
    control_counts[label]={'tokens':len(selected),'withEarlyPartialWithdrawal':sum(bool(c['partialWithdrawals'])for c in selected)}
report={'timezone':'Asia/Jakarta','cases':results,'whaleEvents':all_events,'earlyPartialControls':controls,
        'earlyPartialControlCounts':control_counts,'velocityControlDefinition':I['velocityControlDefinition'],'velocityControls':I.get('velocityControls',[]),'knownWalletFlowWindows':I.get('knownWalletFlowWindows',[]),'historical10SolComparison':I['baselineThresholdMetrics'],
        'limitations':[
            'These are three retrospectively selected tokens; this does not validate a predictive trading rule.',
            'Pool lifetimes end at verified principal PumpSwap withdrawal, not the later dust withdrawal in DAMM v2.',
            'First two liquidity scans cover the first 90 seconds and terminal withdrawal, not every intermediate pool transaction.',
            'Controls are 16 purpose-selected historical cases; early partial withdrawal comparison uses the first 90 seconds only.',
            'Approximate wallet SOL flows include account rent and simultaneous native transfers; they are not exact gross swap receipts.',
            'Net token reduction uses the initial purchase as denominator and includes subsequent rebuys. It is not percent of total token supply.',
            'Observed price is the last earlier stored paper AMM sample, not an executable quote at signal time or simulated realized profit.',
            'Same-second transaction order is not inferred from blockTime; aggregate wallet flows do not depend on that order.',
            'Known-wallet and bundler labels do not establish that other wallets belong to humans.',
            'Jack shadow ended about one minute before withdrawal; the final second is not covered by its stored paper price series.',
        ],
        'provenance':{'input':str(a.input),'inputSha256':hashlib.sha256(a.input.read_bytes()).hexdigest(),
                      'scriptSha256':hashlib.sha256(pathlib.Path(__file__).read_bytes()).hexdigest(),
                      'sourceHashes':I['sourceHashes'],'rawTransactions':used}}
a.output.mkdir(parents=True,exist_ok=True)
(a.output/'analysis.json').write_text(json.dumps(report,ensure_ascii=False,indent=2))
with (a.output/'comparison.csv').open('w',newline='')as f:
    columns=['symbol','mint','suppliedPool','mainPool','initialCreationWib','lifeFromInitialSec','lifeFromMainSec',
             'drainWib','withdrawnSol','earlyPartialCount','whaleInitialBuySolApprox','whaleTotalSellSolApprox',
             'whaleNetReductionPct','firstLargeSaleWib','firstLargeSaleSecondsBeforeDrain','paperPnlPercent']
    w=csv.DictWriter(f,fieldnames=columns,lineterminator='\n');w.writeheader()
    for r in results:
        whale=r['whale'];large=whale['firstSaleGe10Sol']or{}
        w.writerow({k:r.get(k)for k in columns}|{'drainWib':r['drain']['timeWib'],'withdrawnSol':r['drain']['withdrawnSol'],
                    'earlyPartialCount':len(r['earlyPartialWithdrawals']),'whaleInitialBuySolApprox':whale['initialBuySolApprox'],
                    'whaleTotalSellSolApprox':whale['totalSellSolApprox'],'whaleNetReductionPct':whale['netReductionVsInitialTokensPct'],
                    'firstLargeSaleWib':large.get('timeWib'),'firstLargeSaleSecondsBeforeDrain':large.get('secondsBeforeDrain'),
                    'paperPnlPercent':r['paper']['pnlPercent']})
print(json.dumps({'cases':[{k:r[k]for k in ['mint','lifeFromInitialSec','lifeFromMainSec','whaleAtFixedAges']}for r in results],
                  'controls':control_counts,'rawTransactionsUsed':len(used)},ensure_ascii=False,indent=2))
