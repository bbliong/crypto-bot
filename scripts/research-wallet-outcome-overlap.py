#!/usr/bin/env python3
"""Compare frozen unclassified buyer membership across selected rug/win pools."""
import argparse
import collections
import csv
import hashlib
import json
import statistics
from pathlib import Path

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('cache', type=Path)
p.add_argument('report_dir', type=Path)
a = p.parse_args()
source = a.report_dir / 'unclassified-holder-growth.json'
holders = json.loads(source.read_text())
manifest = json.loads((a.cache / 'manifest.json').read_text())
baseline = json.loads((a.report_dir / 'lead-whale-audit.json').read_text())
excluded = set(holders['excludedWallets'])
coverage = {r['mint']: r for r in holders['coverage']}
cohorts = {r['mint']: r for r in holders['rows']}
wsol = 'So11111111111111111111111111111111111111112'
events = []
for case in manifest:
    mint = case['mint']
    final = cohorts[mint]
    start = final['cutoffMs'] - final['ageSec'] * 1000
    end = start + coverage[mint]['contiguousObservedUntilAgeSec'] * 1000
    def balances(rows, token):
        result = collections.defaultdict(float)
        for b in rows:
            if b['mint'] == token:
                q = b['uiTokenAmount']
                result[b.get('owner')] += int(q['amount']) / 10**q['decimals']
        return result
    for sig in case['selected']:
        tx = json.loads((a.cache / 'tx' / (sig['signature'] + '.json')).read_text())
        meta = tx['meta']; tm = tx['blockTime'] * 1000
        if meta.get('err') or not start <= tm <= end:
            continue
        logs = ' '.join(meta.get('logMessages') or [])
        if any('Instruction: ' + op in logs for op in ['CreatePool', 'Withdraw', 'Deposit']):
            continue
        pre = balances(meta.get('preTokenBalances', []), mint)
        post = balances(meta.get('postTokenBalances', []), mint)
        ds = balances(meta.get('postTokenBalances', []), wsol)[case['pool']] - balances(meta.get('preTokenBalances', []), wsol)[case['pool']]
        dt = post[case['pool']] - pre[case['pool']]
        if ds <= 0 or dt >= 0:
            continue
        candidates = [(o, post[o] - pre[o]) for o in pre.keys() | post.keys() if o != case['pool'] and post[o] > pre[o]]
        if not candidates:
            continue
        wallet, delta = max(candidates, key=lambda v: v[1])
        if wallet in excluded or not .9 <= abs(delta / dt) <= 1.1:
            continue
        events.append({'wallet': wallet, 'mint': mint, 'symbol': case['symbol'],
            'outcome': case['outcome'], 'ageSec': (tm - start) / 1000,
            'buySol': ds, 'timeMs': tm, 'signature': sig['signature'],
            'beforePaperEntry': tm < baseline['tokens'][mint]['lane5EntryMs']})
    actual = {e['wallet'] for e in events if e['mint'] == mint}
    expected = set(holders['walletEvidenceAtLastCheckpoint'][mint]['unknownBuyers'])
    assert actual == expected, (mint, len(actual), len(expected))

all_rows, counts = [], []
for window, age in [('FIRST_UP_TO_90S_BEFORE_DRAIN', 90), ('COMMON_FIRST_20S', 20)]:
    for min_sol in [0, .1]:
        selected = [e for e in events if e['ageSec'] <= age and e['buySol'] >= min_sol]
        grouped = collections.defaultdict(list)
        for e in selected:
            grouped[e['wallet']].append(e)
        local = []
        for wallet, es in grouped.items():
            rug = sorted({e['mint'] for e in es if e['outcome'] == 'BOT_RUG_100'})
            win = sorted({e['mint'] for e in es if e['outcome'] == 'BOT_WIN'})
            loss = sorted({e['mint'] for e in es if e['outcome'] == 'BOT_LOSS'})
            category = 'BOTH' if rug and win else 'RUG_ONLY' if rug else 'WIN_ONLY' if win else 'LOSS_ONLY'
            row = {'window': window, 'minimumSingleBuySol': min_sol, 'wallet': wallet,
                'category': category, 'rugTokenCount': len(rug), 'winTokenCount': len(win),
                'ordinaryLossTokenCount': len(loss), 'rugMints': rug, 'winMints': win,
                'ordinaryLossMints': loss,
                'rugTokensSeenBeforePaperEntry': len({e['mint'] for e in es if e['outcome'] == 'BOT_RUG_100' and e['beforePaperEntry']}),
                'winTokensSeenBeforePaperEntry': len({e['mint'] for e in es if e['outcome'] == 'BOT_WIN' and e['beforePaperEntry']}),
                'totalBuySolAcrossObservedPools': sum(e['buySol'] for e in es),
                'maxSingleBuySol': max(e['buySol'] for e in es),
                'medianFirstBuyAgeSec': statistics.median(min(e['ageSec'] for e in es if e['mint'] == mint) for mint in rug + win + loss)}
            local.append(row)
        all_rows.extend(local)
        counts.append({'window': window, 'minimumSingleBuySol': min_sol,
            'walletCounts': dict(collections.Counter(r['category'] for r in local))})
report = {'scope': {'rugTokens': 8, 'paperWinControls': 7, 'ordinaryLossControl': 1,
    'allPaperWinsInOriginalCohort': 25, 'excludedKnownWallets': len(excluded),
    'windowStartWib': holders['windowStartWib'], 'windowEndWib': holders['windowEndWib']},
    'limitations': ['Not seen means absent only from the selected observation window and seven paper-win controls, not absent from all 25 paper wins or token lifetime.',
    'Paper wins can later rugpull; these are paper exit outcomes, not lifetime safe/rug labels.',
    'Long window ends at min(90 seconds, drain age minus one second); common 20-second comparison covers all 16 pools equally.',
    'Unclassified wallets are not verified independent humans. Multiple wallets can belong to one entity.',
    'Attribution requires one owner to explain 90..110 percent of the net pool token change; atomic roundtrips are excluded.',
    'Candidates were selected after observing outcomes. No predictive or fresh out-of-sample validation is claimed.'],
    'sourceSha256': hashlib.sha256(source.read_bytes()).hexdigest(),
    'scriptSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
    'counts': counts, 'rows': all_rows, 'events': events,
    'tokens': [{'mint': c['mint'], 'symbol': c['symbol'], 'outcome': c['outcome']} for c in manifest]}
(a.report_dir / 'wallet-outcome-overlap.json').write_text(json.dumps(report, indent=2))
with (a.report_dir / 'wallet-outcome-overlap.csv').open('w', newline='') as stream:
    writer = csv.DictWriter(stream, fieldnames=list(all_rows[0]), lineterminator='\n')
    writer.writeheader()
    writer.writerows({k: '|'.join(v) if isinstance(v, list) else v for k, v in r.items()} for r in all_rows)
print(json.dumps(counts, indent=2))
