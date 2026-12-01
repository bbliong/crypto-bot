#!/usr/bin/env python3
"""Offline fixed-policy replay: cap only the first traded symbol at 90s."""
import argparse
import collections
import csv
import datetime as dt
import hashlib
import json
import unicodedata
from pathlib import Path

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('trades_file', type=Path)
p.add_argument('output_dir', type=Path)
p.add_argument('--start', default='2026-11-30 22:00:00')
p.add_argument('--end', required=True)
a = p.parse_args()
tz = dt.timezone(dt.timedelta(hours=7))
def ms(value):
    return dt.datetime.fromisoformat(value).replace(tzinfo=tz).timestamp() * 1000
def time_wib(value):
    return dt.datetime.fromtimestamp(value / 1000, tz).strftime('%Y-%m-%d %H:%M:%S')
raw = a.trades_file.read_bytes()
unique = {}
for line in raw.splitlines():
    if not line.strip():
        continue
    trade = json.loads(line)
    if trade.get('laneId') != 'lane5' or not ms(a.start) <= trade.get('entryTime', 0) <= ms(a.end):
        continue
    if trade.get('exitTime', ms(a.end) + 1) > ms(a.end):
        continue
    key = (trade['mint'], trade['entryTime'])
    if key not in unique or unique[key].get('pnlPercent') == 0:
        unique[key] = trade
trades = sorted(unique.values(), key=lambda t: t['entryTime'])
seen, rows = set(), []
for trade in trades:
    symbol = unicodedata.normalize('NFKC', str(trade.get('symbol') or '')).strip().casefold()
    known_family = bool(symbol and symbol != 'syndicate')
    family = symbol if known_family else trade['mint']
    first = family not in seen
    seen.add(family)
    old_pnl = float(trade['pnlPercent'])
    pnl, exit_ms, reason = old_pnl, trade['exitTime'], trade['exitReason']
    snapshot = None
    if first and trade['exitTime'] > trade['entryTime'] + 90000:
        candidates = [s for s in trade.get('priceSnapshots', []) if s.get('source') == 'AMM'
            and 90 <= s['sec'] <= 92 and trade['entryTime'] + s['sec'] * 1000 < trade['exitTime']]
        if not candidates:
            raise ValueError('No eligible AMM quote near 90 seconds; do not impute an exit: ' + trade['mint'])
        snapshot = min(candidates, key=lambda s: s['sec'])
        pnl, exit_ms, reason = float(snapshot['pnlPct']), trade['entryTime'] + snapshot['sec'] * 1000, 'FIRST_NAME_HOLD_CAP_90S'
    rows.append({'mint': trade['mint'], 'symbol': trade['symbol'], 'tokenName': trade.get('tokenName'),
        'familyKey': family, 'knownFamily': known_family, 'firstNameInWindow': first,
        'entryTime': trade['entryTime'], 'entryWib': time_wib(trade['entryTime']),
        'originalExitTime': trade['exitTime'], 'originalExitWib': time_wib(trade['exitTime']),
        'simulatedExitTime': exit_ms, 'simulatedExitWib': time_wib(exit_ms),
        'originalPnlPct': old_pnl, 'simulatedPnlPct': pnl, 'deltaPnlPct': pnl - old_pnl,
        'stakeUsd': trade['stakeUsd'], 'originalGrossPnlUsd': old_pnl / 100 * trade['stakeUsd'],
        'simulatedGrossPnlUsd': pnl / 100 * trade['stakeUsd'],
        'originalExitReason': trade['exitReason'], 'simulatedExitReason': reason,
        'changedExit': snapshot is not None, 'quoteSec': snapshot['sec'] if snapshot else None,
        'quoteSource': snapshot.get('source') if snapshot else None,
        'quotePriceUsd': snapshot.get('priceUsd') if snapshot else None})
def classify(value):
    return 'RUGPULL' if value <= -99 else 'WIN' if value > 0 else 'ORDINARY_LOSS' if value < 0 else 'BREAKEVEN'
def summary(column, usd_column):
    counts = collections.Counter(classify(r[column]) for r in rows)
    repeated = []
    for i, row in enumerate(rows):
        if classify(row[column]) != 'RUGPULL':
            continue
        exit_key = 'originalExitTime' if column == 'originalPnlPct' else 'simulatedExitTime'
        nxt = next((r for r in rows[i + 1:] if r['entryTime'] > row[exit_key]), None)
        if nxt and classify(nxt[column]) == 'RUGPULL':
            repeated.append([row['mint'], nxt['mint']])
    return {'trades': len(rows), 'outcomes': dict(counts),
        'sumPnlPct': round(sum(r[column] for r in rows), 8),
        'totalGrossPnlUsd': round(sum(r[usd_column] for r in rows), 8),
        'rugToRugTransitions': repeated, 'rugToRugTransitionCount': len(repeated)}
report = {'startWib': a.start, 'endWib': a.end,
    'strategy': 'First Adaptive trade per known symbol within the window: add a 90-second hold cap. Retain original exit if earlier. Subsequent same-symbol tokens retain original outcomes.',
    'families': len(seen), 'firstTrades': sum(r['firstNameInWindow'] for r in rows),
    'changedExits': sum(r['changedExit'] for r in rows), 'rows': rows,
    'baseline': summary('originalPnlPct', 'originalGrossPnlUsd'),
    'firstName90s': summary('simulatedPnlPct', 'simulatedGrossPnlUsd'),
    'limitations': ['This is an estimated historical replay using AMM price snapshots, not executable fills or raw quote responses.',
    'A snapshot second labels nominal elapsed time; exact quote-response receipt time was not archived.',
    'Original TP/SL/trailing/rug exits before the cap are preserved, including terminal -100% rug losses.',
    'Subsequent trades and policy choices remain fixed as requested; changes to later auto-promote recommendations are not simulated.',
    'First means first traded Adaptive occurrence in this window, not the first-ever token with this name. Unicode-normalized symbols define families.',
    'Generic SYNDICATE labels are not assumed to identify the same family. They are kept separate by mint; all their original exits precede 90 seconds here.',
    'PnL uses each recorded stake and return without additional gas, swap fees, slippage, or compounding.'],
    'tradesFileSha256': hashlib.sha256(raw).hexdigest(),
    'scriptSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
a.output_dir.mkdir(parents=True, exist_ok=True)
(a.output_dir / 'first-name-90s-backtest.json').write_text(json.dumps(report, indent=2))
with (a.output_dir / 'first-name-90s-backtest.csv').open('w', newline='') as stream:
    writer = csv.DictWriter(stream, fieldnames=list(rows[0]), lineterminator='\n')
    writer.writeheader(); writer.writerows(rows)
print(json.dumps({k: report[k] for k in ['startWib', 'endWib', 'families', 'changedExits', 'baseline', 'firstName90s']}, indent=2))
