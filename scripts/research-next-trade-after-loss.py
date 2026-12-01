#!/usr/bin/env python3
"""Read-only Adaptive successor outcomes and policy reload evidence."""
import argparse
import collections
import datetime as dt
import hashlib
import json
import re
import csv
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('data_dir', type=Path)
parser.add_argument('journal', type=Path)
parser.add_argument('output_dir', type=Path)
parser.add_argument('--start', default='2026-11-30 22:00:00')
parser.add_argument('--end', required=True)
a = parser.parse_args()
tz = dt.timezone(dt.timedelta(hours=7))
def timestamp(value):
    return dt.datetime.fromisoformat(value).replace(tzinfo=tz).timestamp() * 1000
def wib(value):
    return dt.datetime.fromtimestamp(value / 1000, tz).strftime('%Y-%m-%d %H:%M:%S') if value is not None else None
start, end = timestamp(a.start), timestamp(a.end)
raw = {}
def jsonl(path):
    raw[str(path)] = path.read_bytes()
    return [json.loads(line) for line in raw[str(path)].splitlines() if line.strip()]
ledger = jsonl(a.data_dir / 'trades.jsonl')
history = sorted(jsonl(a.data_dir / 'adaptive-policy-history.jsonl'), key=lambda p: p['updatedAtMs'])
unique = {}
for t in ledger:
    if t.get('laneId') != 'lane5' or not start <= t.get('entryTime', 0) <= end:
        continue
    if t.get('exitTime', end + 1) > end:
        continue
    key = (t['mint'], t['entryTime'])
    if key not in unique or unique[key].get('pnlPercent') == 0:
        unique[key] = t
trades = sorted(unique.values(), key=lambda t: t['entryTime'])
keys = ['tpPercent', 'trailingTriggerPercent', 'trailingDistancePercent', 'hardTimeoutSeconds', 'maxPoolAgeSeconds', 'stopLossPercent', 'wsGateMaxPoolAgeSeconds']
patterns = {'tpPercent': r'TP \+([\d.]+)%', 'hardTimeoutSeconds': r'TO ([\d.]+)s',
    'maxPoolAgeSeconds': r'Cap ([\d.]+)s', 'stopLossPercent': r'SL (-?[\d.]+)%',
    'wsGateMaxPoolAgeSeconds': r'Gate ([\d.]+)s'}
reloads = []
for r in jsonl(a.journal):
    message = r.get('MESSAGE', '')
    if 'ADAPTIVE POLICY RELOAD' not in message:
        continue
    tm = int(r['__REALTIME_TIMESTAMP']) / 1000
    if tm > end:
        continue
    policy = {key: float(re.search(pattern, message).group(1)) for key, pattern in patterns.items() if re.search(pattern, message)}
    trailing = re.search(r'Trail \+([\d.]+)%/-([\d.]+)%', message)
    policy.update(trailingTriggerPercent=float(trailing.group(1)) if trailing else 0,
                  trailingDistancePercent=float(trailing.group(2)) if trailing else 0)
    reloads.append({'timeMs': tm, 'timeWib': wib(tm), 'policy': policy, 'message': message})
reloads.sort(key=lambda r: r['timeMs'])
def before(items, key, tm):
    return max((r for r in items if r[key] <= tm), key=lambda r: r[key], default=None)
def outcome(t):
    if t['pnlPercent'] <= -99 or str(t['exitReason']).startswith('RUGPULL'):
        return 'RUGPULL'
    if t['exitReason'] == 'STOP_LOSS':
        return 'STOP_LOSS'
    return 'WIN' if t['pnlPercent'] > 0 else 'OTHER_LOSS' if t['pnlPercent'] < 0 else 'BREAKEVEN'
def brief(t):
    return {key: t.get(key) for key in ['mint', 'symbol', 'entryTime', 'exitTime', 'pnlPercent', 'exitReason']} | {'entryWib': wib(t['entryTime']), 'exitWib': wib(t['exitTime'])}
pairs = []
for index, trade in enumerate(trades):
    if outcome(trade) not in ['RUGPULL', 'STOP_LOSS']:
        continue
    following = next((t for t in trades[index + 1:] if t['entryTime'] > trade['exitTime']), None)
    if not following:
        pairs.append({'source': brief(trade), 'sourceOutcome': outcome(trade), 'next': None, 'nextOutcome': 'NOT_YET_OBSERVED'})
        continue
    old = before(reloads, 'timeMs', trade['exitTime'])
    new = before(reloads, 'timeMs', following['entryTime'])
    written = before(history, 'updatedAtMs', following['entryTime'])
    changed = [key for key in keys if old and new and old['policy'].get(key, 0) != new['policy'].get(key, 0)]
    mismatches = [key for key in keys if new and written and written.get(key) is not None and new['policy'].get(key, 0) != (written.get(key) or 0)]
    matched = bool(new and written and not mismatches)
    pairs.append({'source': brief(trade), 'sourceOutcome': outcome(trade), 'next': brief(following),
        'nextOutcome': outcome(following), 'changedParameterFieldsAfterFailure': changed,
        'workerRulesAtFailureExit': old, 'workerRulesBeforeNextEntry': new,
        'policyWrittenBeforeNextEntry': {key: written.get(key) for key in keys + ['updatedAtMs', 'updatedAtWib', 'regime']} if written else None,
        'writtenPolicyMatchesWorkerReload': matched, 'mismatchedFields': mismatches,
        'policyWritesBetweenFailureAndNextEntry': sum(trade['exitTime'] < h['updatedAtMs'] <= following['entryTime'] for h in history),
        'workerReloadsBetweenFailureAndNextEntry': sum(trade['exitTime'] < r['timeMs'] <= following['entryTime'] for r in reloads),
        'nextPeakObservedPnlPct': max([0] + [s.get('pnlPct', 0) for s in following.get('priceSnapshots', [])])})
summary = []
for label in ['ALL', 'STOP_LOSS', 'RUGPULL']:
    selected = [p for p in pairs if label == 'ALL' or p['sourceOutcome'] == label]
    summary.append({'sourceOutcome': label, 'events': len(selected), 'nextOutcomes': dict(collections.Counter(p['nextOutcome'] for p in selected))})
changed_summary = []
for changed in [True, False]:
    selected = [p for p in pairs if p['next'] and bool(p['changedParameterFieldsAfterFailure']) == changed]
    changed_summary.append({'parametersChanged': changed, 'events': len(selected),
        'nextOutcomes': dict(collections.Counter(p['nextOutcome'] for p in selected))})
report = {'startWib': a.start, 'endWib': a.end, 'lane': 'lane5', 'closedTrades': len(trades),
    'allTradeOutcomes': dict(collections.Counter(outcome(t) for t in trades)),
    'definition': 'First later Adaptive executed trade whose entry is strictly after the failure exit. Win means original paper exit PnL > 0, not merely an interim price rise.',
    'limitations': ['Transitions overlap in loss streaks; these are descriptive counts, not independent trials or future win probabilities.',
    'Skipped feed tokens are not counted. Only Adaptive executed trades are successors.',
    'Historical worker reloads are reconstructed from journal receipt times and explicit reload messages, not native per-trade snapshots.',
    'Core numeric parameter equality is checked; a renamed regime with identical numbers is not counted as a parameter change.',
    'Association between changed parameters and next outcome does not establish causality.'],
    'summary': summary, 'parameterChangeSummary': changed_summary,
    'confirmedWorkerPolicyMatches': sum(p.get('writtenPolicyMatchesWorkerReload', False) for p in pairs),
    'pairs': pairs,
    'inputSha256': {name: hashlib.sha256(blob).hexdigest() for name, blob in raw.items()},
    'scriptSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
a.output_dir.mkdir(parents=True, exist_ok=True)
(a.output_dir / 'next-trade-after-loss.json').write_text(json.dumps(report, indent=2))
flat = []
for p in pairs:
    if not p['next']:
        continue
    row = {'failureSymbol': p['source']['symbol'], 'failureMint': p['source']['mint'],
        'failureExitWib': p['source']['exitWib'], 'failureType': p['sourceOutcome'],
        'nextSymbol': p['next']['symbol'], 'nextMint': p['next']['mint'],
        'nextEntryWib': p['next']['entryWib'], 'nextExitWib': p['next']['exitWib'],
        'nextPnlPct': p['next']['pnlPercent'], 'nextOutcome': p['nextOutcome'],
        'changedParameters': '|'.join(p['changedParameterFieldsAfterFailure']),
        'workerConfirmed': p['writtenPolicyMatchesWorkerReload'],
        'workerReloadWib': (p['workerRulesBeforeNextEntry'] or {}).get('timeWib')}
    for label, item in [('failureExitRules', p['workerRulesAtFailureExit']), ('nextEntryRules', p['workerRulesBeforeNextEntry'])]:
        row.update({label + '_' + key: (item or {}).get('policy', {}).get(key) for key in keys})
    flat.append(row)
with (a.output_dir / 'next-trade-after-loss.csv').open('w', newline='') as stream:
    writer = csv.DictWriter(stream, fieldnames=list(flat[0]), lineterminator='\n')
    writer.writeheader(); writer.writerows(flat)
print(json.dumps({k: report[k] for k in ['startWib', 'endWib', 'closedTrades', 'allTradeOutcomes', 'summary', 'parameterChangeSummary', 'confirmedWorkerPolicyMatches']}, indent=2))
