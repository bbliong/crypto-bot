#!/usr/bin/env python3
"""Descriptive recorded PnL contribution by WIB hour band, lane and guard era."""
import argparse,collections,csv,datetime as dt,hashlib,json
from pathlib import Path
p=argparse.ArgumentParser(description=__doc__)
p.add_argument('snapshot',type=Path);p.add_argument('guard_config',type=Path);p.add_argument('output_dir',type=Path);a=p.parse_args()
raw=a.snapshot.read_bytes();snapshot=json.loads(raw);trades=snapshot['rows'];config=json.loads(a.guard_config.read_bytes());activation=config['activatedAtMs'];tz=dt.timezone(dt.timedelta(hours=7))
def local(ms):return dt.datetime.fromtimestamp(ms/1000,tz)
bands={'00:00-02:59':set(range(0,3)),'20:00-23:59':set(range(20,24)),'COMBINED':set(range(0,3))|set(range(20,24)),'03:00-19:59':set(range(3,20)),'12:00-14:59':set(range(12,15)),'ALL':set(range(24))}
def summary(rows):
    wins=[t for t in rows if t['pnlPercent']>0];losses=[t for t in rows if t['pnlPercent']<0];rugs=[t for t in rows if t['pnlPercent']<=-99]
    value=lambda t:t['stakeUsd']*t['pnlPercent']/100
    positive=sum(value(t) for t in wins);negative=sum(value(t) for t in losses);stake=sum(t['stakeUsd'] for t in rows)
    return {'trades':len(rows),'wins':len(wins),'ordinaryLosses':sum(-99<t['pnlPercent']<0 for t in rows),'rugs':len(rugs),'breakeven':sum(t['pnlPercent']==0 for t in rows),
        'winRatePct':len(wins)/len(rows)*100 if rows else None,'rugRatePct':len(rugs)/len(rows)*100 if rows else None,
        'positiveGrossPnlUsd':round(positive,8),'negativeGrossPnlUsd':round(negative,8),'rugGrossPnlUsd':round(sum(value(t) for t in rugs),8),
        'netOfLossesBeforeFeesUsd':round(positive+negative,8),'normalized050PnlUsd':round(sum(t['pnlPercent']*.005 for t in rows),8),'totalStakeUsd':round(stake,8),
        'pnlOverTotalStakePct':(positive+negative)/stake*100 if stake else None,'profitFactor':positive/abs(negative) if negative else None}
rows=[]
for clock in ['entryTime','exitTime']:
 for lane in ['lane1','lane2','lane3','lane4','lane5']:
  for era in ['ALL','BEFORE_GUARDS','AFTER_GUARDS']:
   selected=[t for t in trades if t['laneId']==lane and (era=='ALL' or (t['entryTime']<activation if era=='BEFORE_GUARDS' else t['entryTime']>=activation))]
   for band,hours in bands.items():
    group=[t for t in selected if local(t[clock]).hour in hours]
    rows.append({'clock':clock,'laneId':lane,'era':era,'hourBandWib':band,**summary(group)})
daily=[]
for day in sorted({local(t['entryTime']).date() for t in trades if t['laneId']=='lane5'}):
 for band,hours in bands.items():
  selected=[t for t in trades if t['laneId']=='lane5' and local(t['entryTime']).date()==day and local(t['entryTime']).hour in hours]
  daily.append({'dateWib':day.isoformat(),'bandWib':band,**summary(selected)})
report={'asOfWib':local(snapshot['endMs']).isoformat(),'guardActivationWib':local(activation).isoformat(),'adaptiveTrades':sum(t['laneId']=='lane5' for t in trades),
 'primaryClock':'entryTime','interpretation':'12-3 interpreted as midnight 00:00 to 02:59 WIB; 20-24 means 20:00 to 23:59 WIB. Noon 12:00-14:59 is included separately in the export.',
 'rows':rows,'dailyAdaptive':daily,
 'limitations':['PnL is recomputed from recorded stake and percentage return to avoid summing rounded cents. These are paper price-based returns, not bank or realized on-chain profit.',
 'Net of losses is before incremental transaction fees, swap fees and slippage; not true net execution PnL.',
 'The same mint may be traded in several lanes. Lane results are separate strategy ledgers, not independent tokens or one shared portfolio.',
 'Guard era uses entry timestamp relative to activation; subsequent policy changes and time-varying market conditions are confounders.',
 'No-trade days or empty hour bands do not establish zero risk. The post-activation evening/midnight sample covers only a short period.',
 'This is a descriptive attribution of existing trades, not a simulation of skipping hours; skipped entries would change guard consumption and auto-promote recommendations.',
 'No time-of-day trading filter or live policy was changed.'],
 'snapshotSha256':hashlib.sha256(raw).hexdigest(),'scriptSha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
a.output_dir.mkdir(parents=True,exist_ok=True);(a.output_dir/'hour-profit-comparison.json').write_text(json.dumps(report,indent=2))
for filename,data in [('hour-profit-comparison.csv',rows),('hour-profit-adaptive-daily.csv',daily)]:
 with (a.output_dir/filename).open('w',newline='') as f:
  w=csv.DictWriter(f,fieldnames=list(data[0]),lineterminator='\n');w.writeheader();w.writerows(data)
for r in rows:
 if r['clock']=='entryTime' and r['laneId']=='lane5' and r['hourBandWib'] in ['00:00-02:59','20:00-23:59','COMBINED','03:00-19:59']:
  print(r['era'],r['hourBandWib'],r['trades'],r['wins'],r['ordinaryLosses'],r['rugs'],r['positiveGrossPnlUsd'],r['negativeGrossPnlUsd'],r['netOfLossesBeforeFeesUsd'])
