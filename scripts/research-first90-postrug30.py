#!/usr/bin/env python3
"""Offline event-ordered replay: first family 90s, configurable post-rug hold cap."""
import argparse
import collections
import csv
import datetime as dt
import hashlib
import heapq
import json
from pathlib import Path

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('first90_report', type=Path)
p.add_argument('trades_file', type=Path)
p.add_argument('output_dir', type=Path)
p.add_argument('--post-rug-seconds', type=int, default=30)
a = p.parse_args()
if a.post_rug_seconds <= 0:
    p.error('--post-rug-seconds must be positive')
guard_key = f'guard{a.post_rug_seconds}Applied'
result_key = f'first90AndPostRug{a.post_rug_seconds}'
raw_base = a.first90_report.read_bytes()
base = json.loads(raw_base)
trades = {}
raw_trades = a.trades_file.read_bytes()
for line in raw_trades.splitlines():
    if line.strip():
        trade = json.loads(line)
        if trade.get('laneId') == 'lane5':
            trades[(trade['mint'], trade['entryTime'])] = trade

def replay(guard_seconds):
    pending, armed, rows = [], None, []
    for index, old in enumerate(base['rows']):
        # Only completed simulated exits can arm the next-entry guard. Original
        # rug labels do not arm it if the earlier cap already saved that trade.
        while pending and pending[0][0] <= old['entryTime']:
            exit_ms, previous_index = heapq.heappop(pending)
            previous = rows[previous_index]
            if previous['simulatedPnlPct'] <= -99:
                armed = previous
        guarded = bool(guard_seconds and armed is not None)
        trigger = armed if guarded else None
        if guarded:
            armed = None
        cap = guard_seconds if guarded else 90 if old['firstNameInWindow'] else None
        trade = trades[(old['mint'], old['entryTime'])]
        assert float(trade['pnlPercent']) == old['originalPnlPct']
        pnl, exit_ms, quote_sec = float(trade['pnlPercent']), trade['exitTime'], None
        reason = trade['exitReason']
        if cap and exit_ms > trade['entryTime'] + cap * 1000:
            candidates = [s for s in trade.get('priceSnapshots', []) if s.get('source') == 'AMM'
                and cap <= s['sec'] <= cap + 2 and trade['entryTime'] + s['sec'] * 1000 < exit_ms]
            if not candidates:
                raise ValueError('Missing AMM quote for cap, no imputed exit: ' + trade['mint'])
            quote = min(candidates, key=lambda s: s['sec'])
            pnl, quote_sec = float(quote['pnlPct']), quote['sec']
            exit_ms = trade['entryTime'] + quote_sec * 1000
            reason = f'POST_RUG_HOLD_CAP_{guard_seconds}S' if guarded else 'FIRST_NAME_HOLD_CAP_90S'
        row = {'mint': old['mint'], 'symbol': old['symbol'], 'familyKey': old['familyKey'],
            'firstNameInWindow': old['firstNameInWindow'], 'entryTime': old['entryTime'],
            'entryWib': old['entryWib'], guard_key: guarded,
            'guardTriggeredByMint': trigger['mint'] if trigger else None,
            'guardTriggeredByExitTime': trigger['simulatedExitTime'] if trigger else None,
            'holdCapSec': cap, 'quoteSec': quote_sec, 'originalPnlPct': old['originalPnlPct'],
            'first90OnlyPnlPct': old['simulatedPnlPct'], 'simulatedPnlPct': pnl,
            'originalExitTime': old['originalExitTime'], 'simulatedExitTime': exit_ms,
            'simulatedExitReason': reason, 'stakeUsd': old['stakeUsd'],
            'simulatedGrossPnlUsd': pnl / 100 * old['stakeUsd'],
            'deltaVsFirst90GrossPnlUsd': (pnl - old['simulatedPnlPct']) / 100 * old['stakeUsd']}
        rows.append(row)
        heapq.heappush(pending, (exit_ms, index))
    return rows

def summarize(rows):
    outcomes = collections.Counter('RUGPULL' if r['simulatedPnlPct'] <= -99 else 'WIN' if r['simulatedPnlPct'] > 0 else 'ORDINARY_LOSS' if r['simulatedPnlPct'] < 0 else 'BREAKEVEN' for r in rows)
    repeated = []
    for i, r in enumerate(rows):
        if r['simulatedPnlPct'] > -99:
            continue
        nxt = next((v for v in rows[i + 1:] if v['entryTime'] > r['simulatedExitTime']), None)
        if nxt and nxt['simulatedPnlPct'] <= -99:
            repeated.append([r['mint'], nxt['mint']])
    return {'trades': len(rows), 'outcomes': dict(outcomes),
        'totalGrossPnlUsd': round(sum(r['simulatedGrossPnlUsd'] for r in rows), 8),
        'rugToRugTransitionCount': len(repeated), 'rugToRugTransitions': repeated}

control = replay(None)
assert [r['simulatedPnlPct'] for r in control] == [r['simulatedPnlPct'] for r in base['rows']]
rows = replay(a.post_rug_seconds)
report = {'startWib': base['startWib'], 'endWib': base['endWib'],
    'strategy': f'First traded family receives 90-second hold cap. After an actual simulated rug exit, the next entry receives a {a.post_rug_seconds}-second hold cap, overriding 90s. The guard is consumed by that entry and rearmed only if another simulated rug exit occurs. Earlier original exits remain.',
    'baseline': base['baseline'], 'first90Only': base['firstName90s'],
    result_key: summarize(rows), 'guardedEntries': sum(r[guard_key] for r in rows),
    'rows': rows, 'guardedRows': [r for r in rows if r[guard_key]],
    'limitations': base['limitations'] + [
        f'{a.post_rug_seconds} seconds is a hold cap after entry, not a waiting period before entry.',
        'Pending simulated exits are processed chronologically before each entry. A prevented historical rug does not arm the next-entry guard.',
        'Only the next entered trade is guarded after each rug; ordinary stop losses do not arm this layer.',
        'Neither historical replay is an independent fresh validation of a strategy selected on these tokens.'],
    'first90ReportSha256': hashlib.sha256(raw_base).hexdigest(),
    'tradesFileSha256': hashlib.sha256(raw_trades).hexdigest(),
    'scriptSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
a.output_dir.mkdir(parents=True, exist_ok=True)
(a.output_dir / f'first90-postrug{a.post_rug_seconds}-backtest.json').write_text(json.dumps(report, indent=2))
with (a.output_dir / f'first90-postrug{a.post_rug_seconds}-backtest.csv').open('w', newline='') as stream:
    writer = csv.DictWriter(stream, fieldnames=list(rows[0]), lineterminator='\n')
    writer.writeheader(); writer.writerows(rows)
print(json.dumps({k: report[k] for k in ['baseline', 'first90Only', result_key, 'guardedEntries']}, indent=2))
