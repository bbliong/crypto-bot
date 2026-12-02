#!/usr/bin/env python3
"""Offline first-minute whale balance audit for previously verified rugpulls."""
import argparse
import csv
import datetime
import hashlib
import json
import pathlib


WSOL = 'So11111111111111111111111111111111111111112'
WIB = datetime.timezone(datetime.timedelta(hours=7))
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('input', type=pathlib.Path)
parser.add_argument('raw_dir', type=pathlib.Path)
parser.add_argument('output_dir', type=pathlib.Path)
args = parser.parse_args()
source = json.loads(args.input.read_text())
wallet = source['wallet']
provenance = {}


def transaction(signature):
    path = args.raw_dir / (signature + '.json')
    raw = path.read_bytes()
    tx = json.loads(raw)
    assert tx['transaction']['signatures'][0] == signature
    assert tx['meta']['err'] is None
    provenance[signature] = hashlib.sha256(raw).hexdigest()
    return tx


def balance(tx, side, owner, mint):
    return sum(int(b['uiTokenAmount']['amount'])
               for b in tx['meta'].get(side + 'TokenBalances', [])
               if b.get('owner') == owner and b['mint'] == mint)


def wib(seconds):
    return datetime.datetime.fromtimestamp(seconds, WIB).isoformat()


assert all(c['paginationComplete'] for c in source['coverage'])
wallet_coverage = next(c for c in source['coverage'] if c['wallet'] == wallet)
assert wallet_coverage['oldest'] * 1000 < min(c['expectedStartMs'] for c in source['cases'])
assert wallet_coverage['newest'] * 1000 >= max(c['expectedDrainMs'] for c in source['cases'])
rows, all_events = [], []
for case in source['cases']:
    mint, pool = case['mint'], case['pool']
    genesis = transaction(case['genesisSignature'])
    drain = transaction(case['drainSignature'])
    start, end = genesis['blockTime'], drain['blockTime']
    assert start * 1000 == case['expectedStartMs']
    assert end * 1000 == case['expectedDrainMs']
    assert 'Program log: Instruction: CreatePool' in genesis['meta']['logMessages']
    assert 'Program log: Instruction: Withdraw' in drain['meta']['logMessages']
    assert balance(genesis, 'post', pool, mint) > 0
    pre_sol, post_sol = (balance(drain, s, pool, WSOL) for s in ['pre', 'post'])
    assert pre_sol > 0 and post_sol / pre_sol < 0.0001
    events = []
    for signature in case['whaleSignatures']:
        tx = transaction(signature)
        assert start <= tx['blockTime'] < end
        pre, post = (balance(tx, s, wallet, mint) for s in ['pre', 'post'])
        if pre == post:
            continue
        events.append({'mint': mint, 'signature': signature,
                       'time': tx['blockTime'], 'slot': tx['slot'],
                       'poolAgeSec': tx['blockTime'] - start,
                       'preRaw': pre, 'postRaw': post, 'deltaRaw': post - pre})
    events.sort(key=lambda e: (e['time'], e['slot'], e['signature']))
    assert events and events[0]['preRaw'] == 0 and events[0]['deltaRaw'] > 0
    initial = events[0]['postRaw']
    # Aggregate by second so same-second swaps do not need an assumed ordering.
    times = sorted({e['time'] for e in events})
    states = []
    for timestamp in times:
        known = [e for e in events if e['time'] <= timestamp]
        remaining = sum(e['deltaRaw'] for e in known)
        states.append({'time': timestamp, 'poolAgeSec': timestamp - start,
                       'netReductionPct': 100 * (1 - remaining / initial),
                       'remainingRaw': remaining})
    # All target-token transitions must reconcile with the last observed balance.
    terminal = [e for e in events if e['time'] == times[-1]]
    assert states[-1]['remainingRaw'] in [e['postRaw'] for e in terminal]
    hit = next((s for s in states if s['netReductionPct'] >= 20), None)
    row = {'symbol': case['symbol'], 'mint': mint, 'pool': pool,
           'poolCreatedWib': wib(start), 'drainWib': wib(end),
           'pumpSwapLifeSec': end - start,
           'drainSignature': case['drainSignature'],
           'drainedSol': (pre_sol - post_sol) / 1e9,
           'paperOutcome': case['paperOutcome'], 'walletTransactions': len(events),
           'initialTokenAmountRaw': initial}
    for age in [15, 30, 45, 60]:
        # Observe integer block timestamps through age - 1, with no post-drain input.
        deadline = start + age - 1
        available = end > deadline
        remaining = sum(e['deltaRaw'] for e in events if e['time'] <= deadline)
        row[f'netReduction{age}Pct'] = 100 * (1 - remaining / initial) if available else None
    row.update(netReductionBeforeDrainPct=states[-1]['netReductionPct'],
               lastBalanceObservationAgeSec=states[-1]['poolAgeSec'],
               maxReductionBeforeDrainPct=max(s['netReductionPct'] for s in states),
               first20PctAgeSec=hit['poolAgeSec'] if hit else None,
               first20PctLeadSec=end - hit['time'] if hit else None,
               reached20PctWithinFirstMinute=bool(hit and hit['poolAgeSec'] < 60),
               paperOpenAtFirst20Pct=bool(hit and case['paperEntryMs'] <= hit['time'] * 1000 < case['paperExitMs']))
    rows.append(row)
    all_events.extend(events)

rows.sort(key=lambda r: r['poolCreatedWib'])
others = [r for r in rows if r['symbol'] != 'geeg']
summary = {'total': len(rows), 'aliveAtFirstMinute': sum(r['netReduction60Pct'] is not None for r in rows),
           'reached20PctWithinFirstMinute': sum(r['reached20PctWithinFirstMinute'] for r in rows),
           'otherThanGeeg': len(others),
           'otherThanGeegReached20PctWithinFirstMinute': sum(r['reached20PctWithinFirstMinute'] for r in others),
           'rugBeforeFirstMinute': sum(r['netReduction60Pct'] is None for r in rows)}
assert summary['total'] == 8
output = {'scope': source['scope'], 'wallet': wallet, 'definition':
          'Net reduction in token balance relative to the first purchase, including rebuys. '
          'Pool time starts at verified PumpSwap CreatePool. Landmarks include transactions through age minus one second. '
          'Missing first-minute observations for pools already drained are null, not zero.',
          'summary': summary, 'rows': rows, 'events': all_events,
          'baselineComparison': source['baselineComparison'],
          'limitations': ['This is the fixed eight-token historical paper -100% cohort, not all observed tokens.',
                          'Only the identified whale wallet is measured; other large holders may behave differently.',
                          'Block timestamps do not reveal transaction ordering within the same second.',
                          'No sale execution or profit at the signal is simulated.',
                          'Twenty percent is a retrospective comparison threshold, not a validated trading rule.'],
          'provenance': {'sourceSha256': source['sourceSha256'],
                         'inputSha256': hashlib.sha256(args.input.read_bytes()).hexdigest(),
                         'scriptSha256': hashlib.sha256(pathlib.Path(__file__).read_bytes()).hexdigest(),
                         'rawResponseSha256': provenance}}
args.output_dir.mkdir(parents=True, exist_ok=True)
(args.output_dir / 'analysis.json').write_text(json.dumps(output, ensure_ascii=False, indent=2))
with (args.output_dir / 'comparison.csv').open('w', newline='') as f:
    writer = csv.DictWriter(f, fieldnames=list(rows[0]), lineterminator='\n')
    writer.writeheader()
    writer.writerows(rows)
print(json.dumps({'summary': summary, 'rows': rows, 'rawResponses': len(provenance)}, indent=2))
