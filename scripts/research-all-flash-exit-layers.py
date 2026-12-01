#!/usr/bin/env python3
"""Read-only historical Flash replay with source provenance, deduplication and quote coverage."""
import argparse
import collections
import csv
import datetime as dt
import hashlib
import heapq
import json
import unicodedata
from pathlib import Path

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('data_dir', type=Path)
p.add_argument('output_dir', type=Path)
p.add_argument('--metadata-cache', type=Path)
a = p.parse_args()
metadata = json.loads(a.metadata_cache.read_text()) if a.metadata_cache else {}
tz = dt.timezone(dt.timedelta(hours=7))
def wib(ms):
    return dt.datetime.fromtimestamp(ms / 1000, tz).strftime('%Y-%m-%d %H:%M:%S')
def priority(path):
    if path.name == 'trades.jsonl':
        return 0 if path.parent == a.data_dir else 1
    return 2 if path.name.startswith('trades.jsonl') else 3

sources, grouped, rejected = [], collections.defaultdict(list), []
for path in sorted(a.data_dir.rglob('*')):
    if not path.is_file() or not (path.name.startswith('trades.jsonl') or path.name.startswith('flash-multi-lane-state.json')):
        continue
    raw = path.read_bytes()
    errors = []
    if path.name.startswith('trades.jsonl'):
        values = []
        for line_no, line in enumerate(raw.splitlines(), 1):
            if not line.strip():
                continue
            try:
                values.append(json.loads(line))
            except json.JSONDecodeError:
                errors.append(line_no)
    else:
        values = [t for lane in json.loads(raw).get('lanes', {}).values() for t in lane.get('closedTrades', [])]
    sources.append({'path': str(path), 'priority': priority(path), 'sha256': hashlib.sha256(raw).hexdigest(),
        'rows': len(values), 'invalidJsonLines': errors, 'mtime': path.stat().st_mtime})
    for t in values:
        valid = t.get('laneId') in ['lane1', 'lane2', 'lane3', 'lane4', 'lane5'] and all(t.get(k) is not None for k in ['mint', 'entryTime', 'exitTime', 'pnlPercent', 'stakeUsd', 'exitReason'])
        if not valid:
            rejected.append({'path': str(path), 'laneId': t.get('laneId'), 'mint': t.get('mint'), 'entryTime': t.get('entryTime'), 'reason': 'MISSING_COMPATIBLE_MULTI_LANE_SCHEMA'})
            continue
        key = (t['laneId'], t['mint'], t['entryTime'])
        grouped[key].append((path, t))

trades, conflicts = [], []
for key, copies in grouped.items():
    copies.sort(key=lambda v: (priority(v[0]), -v[0].stat().st_mtime, str(v[0])))
    path, chosen = copies[0]
    signatures = {(t['exitTime'], t['pnlPercent'], t['exitReason']) for _, t in copies}
    if len(signatures) > 1:
        conflicts.append({'laneId': key[0], 'mint': key[1], 'entryTime': key[2], 'chosenSource': str(path),
            'versions': [{'source': str(q), 'exitTime': t['exitTime'], 'pnlPercent': t['pnlPercent'], 'exitReason': t['exitReason']} for q, t in copies]})
    info = metadata.get(chosen['mint'], {})
    if info.get('symbol') and info['symbol'] != 'SYNDICATE':
        chosen = {**chosen, 'symbol': info['symbol'], 'tokenName': info.get('name') or chosen.get('tokenName')}
    trades.append({**chosen, '_source': str(path), '_copies': len(copies)})

def outcome(pnl):
    return 'RUGPULL' if pnl <= -99 else 'WIN' if pnl > 0 else 'ORDINARY_LOSS' if pnl < 0 else 'BREAKEVEN'

def replay(items, variant):
    guard_seconds = {'FIRST90_POSTRUG30': 30, 'FIRST90_POSTRUG60': 60}.get(variant)
    seen, pending, armed, rows = set(), [], None, []
    for index, t in enumerate(items):
        while pending and pending[0][0] < t['entryTime']:
            _, previous_index = heapq.heappop(pending)
            if rows[previous_index]['pnlPct'] <= -99:
                armed = rows[previous_index]
        symbol = unicodedata.normalize('NFKC', str(t.get('symbol') or '')).strip().casefold()
        known = bool(symbol and symbol != 'syndicate')
        family = symbol if known else t['mint']
        first = family not in seen
        seen.add(family)
        guarded = bool(guard_seconds and armed is not None)
        trigger = armed if guarded else None
        if guarded:
            armed = None
        cap = None if variant == 'ORIGINAL' else guard_seconds if guarded else 90 if first else None
        pnl, exit_ms, quote_sec, reason = t['pnlPercent'], t['exitTime'], None, t['exitReason']
        if cap and exit_ms > t['entryTime'] + cap * 1000:
            candidates = [s for s in t.get('priceSnapshots', []) if s.get('source') == 'AMM'
                and cap <= s['sec'] <= cap + 2 and t['entryTime'] + s['sec'] * 1000 < exit_ms]
            if not candidates:
                return {'status': 'UNSUPPORTED_MISSING_AMM_QUOTE', 'summary': None, 'rows': [],
                    'firstMissingQuote': {'mint': t['mint'], 'symbol': t.get('symbol'), 'entryWib': wib(t['entryTime']),
                        'requestedCapSec': cap, 'originalHoldSec': (t['exitTime'] - t['entryTime']) / 1000,
                        'source': t['_source'], 'note': 'No aggregate result claimed for this lane/variant; guard state after this missing exit is unknown.'}}
            quote = min(candidates, key=lambda s: s['sec'])
            pnl, quote_sec, exit_ms = quote['pnlPct'], quote['sec'], t['entryTime'] + quote['sec'] * 1000
            reason = f'POST_RUG_HOLD_CAP_{cap}S' if guarded else 'FIRST_NAME_HOLD_CAP_90S'
        row = {'laneId': t['laneId'], 'variant': variant, 'mint': t['mint'], 'symbol': t.get('symbol'),
            'entryTime': t['entryTime'], 'entryWib': wib(t['entryTime']), 'originalExitTime': t['exitTime'],
            'exitTime': exit_ms, 'exitWib': wib(exit_ms), 'firstFamilyOccurrence': first,
            'knownFamily': known, 'guardApplied': guarded, 'guardTriggerMint': trigger['mint'] if trigger else None,
            'guardTriggerExitTime': trigger['exitTime'] if trigger else None,
            'holdCapSec': cap, 'quoteSec': quote_sec, 'originalPnlPct': t['pnlPercent'], 'pnlPct': pnl,
            'stakeUsd': t['stakeUsd'], 'grossPnlRecordedStakeUsd': pnl / 100 * t['stakeUsd'],
            'grossPnlAt050Usd': pnl / 100 * .5, 'exitReason': reason, 'source': t['_source']}
        rows.append(row)
        heapq.heappush(pending, (exit_ms, index))
    repeated = []
    for index, row in enumerate(rows):
        if row['pnlPct'] > -99:
            continue
        nxt = next((r for r in rows[index + 1:] if r['entryTime'] > row['exitTime']), None)
        if nxt and nxt['pnlPct'] <= -99:
            repeated.append([row['mint'], nxt['mint']])
    return {'status': 'COMPLETE', 'summary': {'trades': len(rows),
        'outcomes': dict(collections.Counter(outcome(r['pnlPct']) for r in rows)),
        'grossPnlRecordedStakeUsd': round(sum(r['grossPnlRecordedStakeUsd'] for r in rows), 8),
        'grossPnlAt050Usd': round(sum(r['grossPnlAt050Usd'] for r in rows), 8),
        'changedExits': sum(r['quoteSec'] is not None for r in rows),
        'guardedEntries': sum(r['guardApplied'] for r in rows),
        'rugToRugTransitionCount': len(repeated), 'rugToRugTransitions': repeated}, 'rows': rows}

results, lane_inventory = {}, []
for lane in ['lane1', 'lane2', 'lane3', 'lane4', 'lane5']:
    items = sorted([t for t in trades if t['laneId'] == lane], key=lambda t: t['entryTime'])
    lane_inventory.append({'laneId': lane, 'trades': len(items), 'firstEntryWib': wib(items[0]['entryTime']),
        'lastEntryWib': wib(items[-1]['entryTime']), 'stakes': dict(collections.Counter(str(t['stakeUsd']) for t in items)),
        'missingSnapshots': sum(not t.get('priceSnapshots') for t in items)})
    results[lane] = {variant: replay(items, variant) for variant in ['ORIGINAL', 'FIRST90', 'FIRST90_POSTRUG30', 'FIRST90_POSTRUG60']}
report = {'checkedAtWib': wib(dt.datetime.now(tz).timestamp() * 1000),
    'metadataRecovery': {'source': str(a.metadata_cache) if a.metadata_cache else None, 'mints': len(metadata), 'sha256': hashlib.sha256(a.metadata_cache.read_bytes()).hexdigest() if a.metadata_cache else None},
    'scope': 'All compatible stored Flash multi-lane ledgers, backups, and closed-trade state snapshots under data/follower-flash. Other bot strategies and raw feed events are not treated as Flash executions.',
    'sourceCount': len(sources), 'compatibleRowsIncludingCopies': sum(len(v) for v in grouped.values()),
    'uniqueTrades': len(trades), 'distinctMintsAcrossLanes': len({t['mint'] for t in trades}),
    'removedDuplicateCopies': sum(len(v) - 1 for v in grouped.values()),
    'sourcePriority': 'Current main ledger, then archived canonical ledgers, then backup ledgers, then state snapshots; latest mtime breaks ties within a priority.',
    'sources': sources, 'outcomeConflictsResolved': conflicts, 'rejectedRows': rejected,
    'laneInventory': lane_inventory, 'results': results,
    'limitations': ['All data means all surviving compatible Flash executions, not proof that no earlier history was lost.',
    'The five lanes often trade the same mint; lane counts are not independent tokens.',
    'First family is determined over each lane entire available history, without daily or archive resets. Names come from stored trade metadata.',
    'Missing generic SYNDICATE names are kept as separate mints; no guess about their family identity is made.',
    'Prior TP/SL/trailing exits and terminal rug losses are preserved if earlier; capped exits require an AMM snapshot between the cap and cap+2s before original exit.',
    'If a required quote is missing, that whole lane/variant is marked unsupported; no exit price or downstream guard state is invented.',
    'This is fixed-policy historical replay. Later recommendations from auto-promote are not recomputed.',
    'PnL excludes incremental fees, execution slippage and compounding. Recorded stakes vary; normalized $0.50 returns are also provided.',
    'Snapshot seconds are nominal elapsed times, not archived exact response-receipt timestamps.',
    'These are exploratory retrospective comparisons, not independent fresh validation.'],
    'scriptSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
a.output_dir.mkdir(parents=True, exist_ok=True)
(a.output_dir / 'all-history-exit-layers.json').write_text(json.dumps(report, indent=2))
flat = [r for lane in results.values() for result in lane.values() for r in result['rows']]
with (a.output_dir / 'all-history-exit-layers.csv').open('w', newline='') as stream:
    writer = csv.DictWriter(stream, fieldnames=list(flat[0]), lineterminator='\n')
    writer.writeheader(); writer.writerows(flat)
summary = [{'laneId': lane, 'variant': variant, 'status': item['status'], **(item['summary'] or {})} for lane, variants in results.items() for variant, item in variants.items()]
matrix = []
adaptive = results['lane5']
for index, original in enumerate(adaptive['ORIGINAL']['rows']):
    row = {key: original[key] for key in ['mint', 'symbol', 'entryWib', 'stakeUsd', 'firstFamilyOccurrence', 'knownFamily', 'source']}
    for variant, item in adaptive.items():
        if item['status'] != 'COMPLETE':
            continue
        simulated = item['rows'][index]
        assert simulated['mint'] == original['mint'] and simulated['entryTime'] == original['entryTime']
        for key in ['pnlPct', 'exitWib', 'holdCapSec', 'guardApplied', 'quoteSec']:
            row[variant + '_' + key] = simulated[key]
    matrix.append(row)
with (a.output_dir / 'all-history-adaptive-exit-layers.csv').open('w', newline='') as stream:
    writer = csv.DictWriter(stream, fieldnames=list(matrix[0]), lineterminator='\n')
    writer.writeheader(); writer.writerows(matrix)
print(json.dumps({'inventory': lane_inventory, 'sourceCount': len(sources), 'uniqueTrades': len(trades), 'conflicts': len(conflicts), 'summary': summary}, indent=2))
