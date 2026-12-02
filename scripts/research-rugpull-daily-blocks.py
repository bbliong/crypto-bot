#!/usr/bin/env python3
"""Daily recorded rug-loss exit times and non-overlapping 3-hour WIB buckets."""
import argparse,collections,csv,datetime as dt,hashlib,json
from pathlib import Path
p=argparse.ArgumentParser(description=__doc__)
p.add_argument('snapshot',type=Path);p.add_argument('output_dir',type=Path);a=p.parse_args()
raw=a.snapshot.read_bytes();source=json.loads(raw);tz=dt.timezone(dt.timedelta(hours=7))
def local(ms):return dt.datetime.fromtimestamp(ms/1000,tz)
trades=source['rows'];adaptive=[t for t in trades if t['laneId']=='lane5']
by_mint=collections.defaultdict(list)
for t in trades:by_mint[t['mint']].append(t)
unique_rugs=[min((t for t in ts if t['pnlPercent']<=-99),key=lambda t:t['exitTime']) for ts in by_mint.values() if any(t['pnlPercent']<=-99 for t in ts)]
scopes={'ALL_FLASH_UNIQUE_MINT':(trades,unique_rugs),'ADAPTIVE':(adaptive,[t for t in adaptive if t['pnlPercent']<=-99])}
labels=[f'{h:02d}:00–{h+2:02d}:59' for h in range(0,24,3)]
results={};events=[]
for scope,(exposure,rugs) in scopes.items():
 start=min(local(t['entryTime']).date() for t in exposure);end=local(source['endMs']).date();rows=[]
 for i in range((end-start).days+1):
  day=start+dt.timedelta(days=i);rs=sorted([t for t in rugs if local(t['exitTime']).date()==day],key=lambda t:t['exitTime'])
  exits=[t for t in exposure if local(t['exitTime']).date()==day]
  buckets=[]
  for b in range(8):
   block_rugs=[t for t in rs if local(t['exitTime']).hour//3==b]
   observed=sum(local(t['exitTime']).hour//3==b for t in exits)
   buckets.append({'label':labels[b],'rugs':len(block_rugs),'observedLaneExits':observed,'hasRecordedExposure':observed>0})
  rows.append({'dateWib':day.isoformat(),'totalRugs':len(rs),'rugTimesWib':[local(t['exitTime']).strftime('%H:%M:%S') for t in rs],
   'buckets':buckets,'partialCalendarDay':day==end})
  for t in rs:events.append({'scope':scope,'dateWib':day.isoformat(),'exitTimeWib':local(t['exitTime']).strftime('%H:%M:%S'),
   'entryWib':local(t['entryTime']).strftime('%Y-%m-%d %H:%M:%S'),'blockWib':labels[local(t['exitTime']).hour//3],
   'mint':t['mint'],'symbol':t.get('symbol'),'laneId':t['laneId'],'pnlPercent':t['pnlPercent'],'exitReason':t['exitReason']})
 results[scope]={'totalRugs':len(rugs),'days':rows,'bucketTotals':[sum(r['buckets'][b]['rugs'] for r in rows) for b in range(8)]}
report={'asOfWib':local(source['endMs']).isoformat(),'clock':'Recorded bot exit time in Asia/Jakarta, not historical entry time or separately verified on-chain LP withdrawal time.',
 'uniqueTradedMints':len(by_mint),'flashLaneExecutions':len(trades),'adaptiveTrades':len(adaptive),'scopes':results,
 'limitations':['All-Flash table counts each rug-labeled mint once, at its earliest recorded rug exit across lanes; not every lane loss is an independent token.',
 'Rug means recorded PnL <=-99%; a later pool drain after profitable bot exit is not included.',
 'A zero counts no recorded rug; it is not evidence of continuous coverage or a safe trading period. Dash rendering indicates no recorded closed-trade exposure.',
 'Current date is partial. Future hours and periods with no closed trades are not treated as proven zero-risk periods.',
 'Historical rule changes and old concentrated bursts affect comparisons; no time-of-day trading rule was changed.'],
 'snapshotSha256':hashlib.sha256(raw).hexdigest(),'scriptSha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
a.output_dir.mkdir(parents=True,exist_ok=True)
(a.output_dir/'daily-rugpull-3h.json').write_text(json.dumps(report,indent=2))
flat=[]
for scope,g in results.items():
 for row in g['days']:
  flat.append({'scope':scope,'dateWib':row['dateWib'],'totalRugs':row['totalRugs'],'exactTimesWib':' | '.join(row['rugTimesWib']),
   **{f'block_{b*3:02d}_{b*3+3:02d}':v['rugs'] for b,v in enumerate(row['buckets'])}})
for name,rows in [('daily-rugpull-3h.csv',flat),('rugpull-exact-times.csv',events)]:
 with (a.output_dir/name).open('w',newline='') as f:
  w=csv.DictWriter(f,fieldnames=list(rows[0]),lineterminator='\n');w.writeheader();w.writerows(rows)
for scope,g in results.items():
 print(scope,'total',g['totalRugs'],'block totals',g['bucketTotals'])
 for row in g['days']:
  cells=[str(v['rugs']) if v['hasRecordedExposure'] else '—' for v in row['buckets']]
  print('| '+row['dateWib'][8:10]+'/'+row['dateWib'][5:7]+' | '+' | '.join(cells)+' | '+str(row['totalRugs'])+' |')
 if scope=='ADAPTIVE':
  for row in g['days']:print(row['dateWib'],', '.join(t[:5] for t in row['rugTimesWib']))
