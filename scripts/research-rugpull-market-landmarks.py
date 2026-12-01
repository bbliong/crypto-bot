#!/usr/bin/env python3
"""Historical pool-age study. No worker, policy, or live trading writes."""
import json, pathlib, collections, statistics, math, datetime, argparse
parser=argparse.ArgumentParser(description='Offline same-age market features using only pool transactions at least one second before each landmark.')
parser.add_argument('raw_cache',type=pathlib.Path)
parser.add_argument('baseline_json',type=pathlib.Path)
parser.add_argument('wallet_raw_dir',type=pathlib.Path)
parser.add_argument('output_json',type=pathlib.Path)
args=parser.parse_args()
D=args.raw_cache
M=json.load(open(D/'manifest.json'))
G={r['mint']:r for r in json.load(open(D/'pool-outcomes.json')) if r.get('pool')}
A=json.load(open(args.baseline_json))
W='So11111111111111111111111111111111111111112'
WHALE='3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34'
LEAD='F393sG5z8sjAWMTehMnpPizNKfkTYMoieXuYQRwrXyUk'
rows=[];coverage=[];event_output=[]

def balances(token_rows):
    result=collections.defaultdict(int); decimals={}
    for b in token_rows:
        key=(b.get('owner'),b['mint']);result[key]+=int(b['uiTokenAmount']['amount']);decimals[b['mint']]=b['uiTokenAmount']['decimals']
    return result,decimals

def latest_state(states, cutoff):
    eligible=[s for s in states if s['timeMs']<=cutoff]
    if not eligible:return None
    slot=max(s['slot'] for s in eligible)
    final_slot=[s for s in eligible if s['slot']==slot]
    changed=[s for s in final_slot if s['prePair']!=s['postPair']]
    if not changed:return final_slot[-1]
    before={s['prePair'] for s in changed}
    terminal=[s for s in changed if s['postPair'] not in before]
    return terminal[0] if len(terminal)==1 else None

for case in M:
    g=G[case['mint']];pool=case['pool'];mint=g['mint'];states=[];events=[];missing=[]
    for s in case['selected']:
        p=D/'tx'/(s['signature']+'.json')
        if not p.exists():missing.append(s['signature']);continue
        t=json.load(open(p));meta=t['meta']
        if meta.get('err'):continue
        pre,dp=balances(meta.get('preTokenBalances',[]));post,dq=balances(meta.get('postTokenBalances',[]));decimals=(dq|dp).get(mint,6)
        before=(pre[(pool,W)],pre[(pool,mint)]);after=(post[(pool,W)],post[(pool,mint)])
        tm=t['blockTime']*1000
        state={'timeMs':tm,'slot':t['slot'],'signature':s['signature'],'prePair':before,'postPair':after,'sol':after[0]/1e9,'token':after[1]/10**decimals}
        state['midPriceSol']=state['sol']/state['token'] if state['token']>0 else None
        states.append(state)
        dsol=(after[0]-before[0])/1e9;dtok=after[1]-before[1]
        logs=' '.join(meta.get('logMessages')or[])
        if any('Instruction: '+op in logs for op in ['CreatePool','Withdraw','Deposit']):continue
        if dsol*dtok>=0 or abs(dsol)<1e-6:continue
        owners={owner for owner,m in set(pre)|set(post) if m==mint and owner!=pool}
        candidates=[(o,post[(o,mint)]-pre[(o,mint)]) for o in owners if (post[(o,mint)]-pre[(o,mint)])*dtok<0]
        maker=None;fraction=None
        if candidates:
            maker,delta=max(candidates,key=lambda x:abs(x[1]));fraction=abs(delta/dtok)
        attributable=fraction is not None and .9<=fraction<=1.1
        role='OTHER'
        if not attributable:role='AMBIGUOUS'
        elif maker==WHALE:role='WHALE'
        elif maker==LEAD:role='LEAD'
        elif maker==g['creator']:role='CREATOR'
        ev={'mint':mint,'timeMs':tm,'slot':t['slot'],'signature':s['signature'],'action':'BUY' if dsol>0 else 'SELL','sol':abs(dsol),'net':dsol,'maker':maker,'role':role}
        events.append(ev)
    assert not missing, (mint,len(missing))
    assert case['genesisCreateInstruction']
    states.sort(key=lambda s:(s['timeMs'],s['slot']))
    first_buy=next(e for e in A['tokens'][mint]['events'] if e['action']=='BUY' and e['role']=='WHALE')
    raw=json.load(open(args.wallet_raw_dir/(first_buy['signature']+'.json')))
    ref_tokens=raw['meta']['postTokenBalances']
    ref_sol=sum(float(b['uiTokenAmount']['uiAmountString']) for b in ref_tokens if b['owner']==pool and b['mint']==W)
    ref_tok=sum(float(b['uiTokenAmount']['uiAmountString']) for b in ref_tokens if b['owner']==pool and b['mint']==mint)
    ref_price=ref_sol/ref_tok
    for age in [15,20,30,45,60,90]:
        target=g['poolStartMs']+age*1000;deadline=target-1000
        drain=g['verifiedDrain']
        if drain and drain['timeMs']<=target:continue
        assert deadline<=case['endMs']
        known=[e for e in events if e['timeMs']<=deadline]
        current=latest_state(states,deadline)
        prev=latest_state(states,deadline-15000)
        if current is None:continue
        others=[e for e in known if e['role'] in ['OTHER','AMBIGUOUS']]
        recent=[e for e in others if deadline-15000<e['timeMs']<=deadline]
        previous=[e for e in others if deadline-30000<e['timeMs']<=deadline-15000]
        recent_buys=[e for e in recent if e['action']=='BUY']
        recent_sells=[e for e in recent if e['action']=='SELL']
        earlier_buyers={e['maker'] for e in others if e['action']=='BUY' and e['timeMs']<=deadline-15000 and e['role']=='OTHER' and e['sol']>=.1}
        fresh={e['maker'] for e in recent_buys if e['role']=='OTHER' and e['sol']>=.1 and e['maker'] not in earlier_buyers}
        even_earlier={e['maker'] for e in others if e['action']=='BUY' and e['timeMs']<=deadline-30000 and e['role']=='OTHER' and e['sol']>=.1}
        prev_fresh={e['maker'] for e in previous if e['action']=='BUY' and e['role']=='OTHER' and e['sol']>=.1 and e['maker'] not in even_earlier}
        peaks=[s['midPriceSol'] for s in states if s['timeMs']<=deadline and s['midPriceSol'] and s['sol']>1]
        buy_sol=sum(e['sol']for e in recent_buys);sell_sol=sum(e['sol']for e in recent_sells)
        row={'mint':mint,'symbol':g['symbol'],'paperOutcome':g['outcome'],'poolStartMs':g['poolStartMs'],'ageSec':age,'observationDeadlineMs':deadline,'latestInputMs':max([e['timeMs']for e in known]+[current['timeMs']]),'split':'EARLIER' if g['poolStartMs']<datetime.datetime.fromisoformat('2026-12-01T04:00:00+07:00').timestamp()*1000 else 'LATER','earlyDrain180':bool(drain and drain['ageSec']<=180),'drainWithin60':bool(drain and target<drain['timeMs']<=target+60000),'actualDrainAge':drain['ageSec']if drain else None,'poolSol':current['sol'],'priceVsWhaleEntryPct':(current['midPriceSol']/ref_price-1)*100,'priceRet15Pct':(current['midPriceSol']/prev['midPriceSol']-1)*100 if prev and prev['midPriceSol'] else None,'priceDrawdownPct':(1-current['midPriceSol']/max(peaks))*100 if peaks else 0,'otherBuySolLast15':buy_sol,'otherSellSolLast15':sell_sol,'otherNetSolLast15':buy_sol-sell_sol,'otherNewBuyersLast15':len(fresh),'otherNewBuyersPrev15':len(prev_fresh),'newBuyerCountRatio':len(fresh)/len(prev_fresh) if prev_fresh else None,'otherUniqueBuyersLast15':len({e['maker']for e in recent_buys if e['role']=='OTHER'}),'otherNetFlowAcceleration':sum(e['net']for e in recent)-sum(e['net']for e in previous)}
        assert row['latestInputMs']<=deadline
        rows.append(row)
    coverage.append({'mint':mint,'selected':len(case['selected']),'missing':0,'directional':len(events),'states':len(states)})
    event_output.extend(events)
args.output_json.write_text(json.dumps({'coverage':coverage,'rows':rows},indent=2))
for age in [20,30,45,60]:
    selected=[r for r in rows if r['ageSec']==age]
    print('AGE',age,'n',len(selected))
    for label in [True,False]:
        group=[r for r in selected if r['earlyDrain180']==label]
        print(label,len(group),{k:round(statistics.median(r[k]for r in group),3) for k in ['otherNetSolLast15','otherNewBuyersLast15','priceVsWhaleEntryPct','priceDrawdownPct']})
