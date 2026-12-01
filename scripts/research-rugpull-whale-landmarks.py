#!/usr/bin/env python3
"""Read-only fixed-age whale-flow feature extraction."""
import json, pathlib, collections, math, csv, datetime, statistics, argparse
parser=argparse.ArgumentParser(description='Whale-only features at fixed actual pool ages; outcome columns are labels and never decision inputs.')
parser.add_argument('baseline_json',type=pathlib.Path)
parser.add_argument('pool_outcomes_json',type=pathlib.Path)
parser.add_argument('output_json',type=pathlib.Path)
args=parser.parse_args()
A = json.load(open(args.baseline_json))
G = json.load(open(args.pool_outcomes_json))
rows = []
SPLIT = datetime.datetime.fromisoformat('2026-12-01T04:00:00+07:00').timestamp() * 1000
for g in G:
    if not g.get('pool'):
        continue
    token = A['tokens'][g['mint']]
    events = sorted([e for e in token['events'] if e['role'] == 'WHALE'], key=lambda e: (e['timeMs'], e['slot']))
    initial = next(e for e in events if e['action'] == 'BUY')
    drain = g['verifiedDrain']
    for age in [15, 20, 30, 45, 60, 90]:
        target = g['poolStartMs'] + age * 1000
        if drain and drain['timeMs'] <= target:
            continue
        deadline = target - 1000
        available = [e for e in events if e['timeMs'] <= deadline]
        buys = [e for e in available if e['action'] == 'BUY']
        sells = [e for e in available if e['action'] == 'SELL']
        largest = max(sells, key=lambda e: e['solAmount']) if sells else None
        big = next((e for e in sells if e['solAmount'] >= 5), None)
        latest = available[-1] if available else None
        buy_sol = sum(e['solAmount'] for e in buys)
        sell_sol = sum(e['solAmount'] for e in sells)
        recent = [e for e in available if target - 16000 < e['timeMs'] <= deadline]
        row = {
            'mint': g['mint'], 'symbol': g['symbol'], 'paperOutcome': g['outcome'],
            'poolStartMs': g['poolStartMs'], 'ageSec': age,
            'observationDeadlineMs': deadline,
            'lastInputEventMs': max(e['timeMs'] for e in available) if available else None,
            'split': 'EARLIER' if g['poolStartMs'] < SPLIT else 'LATER',
            'earlyDrain180': bool(drain and drain['ageSec'] <= 180),
            'drainWithin60': bool(drain and target < drain['timeMs'] <= target + 60000),
            'actualDrainAge': drain['ageSec'] if drain else None,
            'initialWhaleSol': initial['solAmount'],
            'capitalRecoveredRatio': sell_sol / buy_sol if buy_sol else None,
            'largestSellToInitialCapital': largest['solAmount'] / initial['solAmount'] if largest else 0,
            'largestHoldingFractionSold': max([e['fractionSold'] or 0 for e in sells] or [0]),
            'holdingRetention': latest['tokenPost'] / initial['tokenPost'] if latest and initial['tokenPost'] else None,
            'netWhaleFlowLast15': sum(e['solAmount'] * (1 if e['action'] == 'BUY' else -1 if e['action'] == 'SELL' else 0) for e in recent),
            'whaleSaleCountLast15': sum(e['action'] == 'SELL' for e in recent),
            'whaleRebuyAfterBigSaleSol': sum(e['solAmount'] for e in buys if big and e['timeMs'] > big['timeMs']),
            'secondsSinceBigSale': (target - big['timeMs']) / 1000 if big else None,
            'whaleBuySolCum': buy_sol, 'whaleSellSolCum': sell_sol,
        }
        assert row['lastInputEventMs'] is None or row['lastInputEventMs'] <= row['observationDeadlineMs']
        rows.append(row)
args.output_json.write_text(json.dumps(rows, indent=2))
for age in [20, 30, 45, 60, 90]:
    selected = [r for r in rows if r['ageSec'] == age]
    print('AGE', age, 'N', len(selected), 'earlyDrain', sum(r['earlyDrain180'] for r in selected), 'drainSoon', sum(r['drainWithin60'] for r in selected))
    for label in [True, False]:
        group = [r for r in selected if r['earlyDrain180'] == label]
        print(' early', label, 'N', len(group), {k: round(statistics.median(r[k] for r in group), 3) for k in ['capitalRecoveredRatio', 'holdingRetention', 'netWhaleFlowLast15']})
