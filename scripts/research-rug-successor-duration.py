#!/usr/bin/env python3
"""Offline successor timing after a paper rug, keeping pool and trade clocks separate."""
import argparse
import csv
import hashlib
import json
import statistics
from pathlib import Path

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('report_dir', type=Path)
p.add_argument('trades_file', type=Path)
a = p.parse_args()
base = json.loads((a.report_dir / 'next-trade-after-loss.json').read_text())
pools = {r['mint']: r for r in json.loads((a.report_dir / 'same-age-investigation.json').read_text())['poolOutcomes']}
trades = {}
for line in a.trades_file.read_text().splitlines():
    if not line.strip():
        continue
    t = json.loads(line)
    if t.get('laneId') == 'lane5':
        trades[(t['mint'], t['entryTime'])] = t
rows = []
for pair in base['pairs']:
    if pair['sourceOutcome'] != 'RUGPULL' or not pair['next']:
        continue
    t = trades[(pair['next']['mint'], pair['next']['entryTime'])]
    g = pools.get(t['mint'], {})
    drain = g.get('verifiedDrain') or {}
    rows.append({'previousRugMint': pair['source']['mint'], 'previousRugExitWib': pair['source']['exitWib'],
        'nextMint': t['mint'], 'nextSymbol': t['symbol'], 'nextOutcome': pair['nextOutcome'],
        'nextEntryWib': pair['next']['entryWib'], 'nextExitWib': pair['next']['exitWib'],
        'holdUntilPaperExitSec': (t['exitTime'] - t['entryTime']) / 1000,
        'holdUntilVerifiedDrainSec': (drain['timeMs'] - t['entryTime']) / 1000 if drain else None,
        'poolAgeAtVerifiedDrainSec': drain.get('ageSec'),
        'poolAgeAtEntrySec': (t['entryTime'] - g['poolStartMs']) / 1000 if g.get('poolStartMs') else None,
        'waitFromPreviousRugExitUntilNextEntrySec': (t['entryTime'] - pair['source']['exitTime']) / 1000,
        'timeBetweenPaperExitsSec': (t['exitTime'] - pair['source']['exitTime']) / 1000})
summaries = []
for outcome in sorted({r['nextOutcome'] for r in rows}):
    selected = [r for r in rows if r['nextOutcome'] == outcome]
    group = {'nextOutcome': outcome, 'count': len(selected)}
    for key in ['holdUntilPaperExitSec', 'holdUntilVerifiedDrainSec', 'poolAgeAtVerifiedDrainSec', 'waitFromPreviousRugExitUntilNextEntrySec', 'timeBetweenPaperExitsSec']:
        values = [r[key] for r in selected if r[key] is not None]
        group[key] = {'n': len(values), 'mean': statistics.mean(values), 'median': statistics.median(values), 'min': min(values), 'max': max(values)} if values else None
    summaries.append(group)
result = {'startWib': base['startWib'], 'endWib': base['endWib'], 'rows': rows, 'summaries': summaries,
    'limitations': ['Only three rug-to-rug transitions in this frozen sample; means are not safe holding limits.',
    'Paper exit time includes detection latency after on-chain drain. Both clocks are reported separately.',
    'Winning successor holding times end at the bot exit, not at token death. Their eventual drain ages are separately reported where known.',
    'Time between rug exits includes waiting for a new entry, so it is not the next token lifetime.',
    'No entry, exit, cooldown, or policy changes were applied.'],
    'provenance': {'transitionReportSha256': hashlib.sha256((a.report_dir / 'next-trade-after-loss.json').read_bytes()).hexdigest(),
        'scriptSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}}
(a.report_dir / 'post-rug-successor-duration.json').write_text(json.dumps(result, indent=2))
with (a.report_dir / 'post-rug-successor-duration.csv').open('w', newline='') as stream:
    writer = csv.DictWriter(stream, fieldnames=list(rows[0]), lineterminator='\n')
    writer.writeheader(); writer.writerows(rows)
print(json.dumps(summaries, indent=2))
