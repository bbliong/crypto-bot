#!/usr/bin/env python3
"""Check three previously reported wallet candidates against all 42 paper tokens."""
import argparse
import collections
import csv
import hashlib
import json
from pathlib import Path

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('cache', type=Path)
p.add_argument('report_dir', type=Path)
a = p.parse_args()
manifest = json.loads((a.cache / 'manifest.json').read_text())
base = json.loads((a.report_dir / 'lead-whale-audit.json').read_text())
cohort = {m: t for m, t in base['tokens'].items() if t['trades']}
assert len(cohort) == 42
assert sum(t['outcome'] == 'BOT_WIN' for t in cohort.values()) == 25
pools = {r['mint']: r for r in json.loads((a.report_dir / 'same-age-investigation.json').read_text())['poolOutcomes']}
wsol = 'So11111111111111111111111111111111111111112'
events, unresolved, raw_hashes, non_swaps = [], [], {}, []
def balances(rows):
    out = collections.defaultdict(int)
    for b in rows:
        out[(b.get('owner'), b['mint'])] += int(b['uiTokenAmount']['amount'])
    return out
for c in manifest['coverage']:
    assert c['paginationComplete']
    assert c['startMs'] == manifest['startMs'] and c['endMs'] == manifest['endMs']
    wallet = c['wallet']
    for s in c['selected']:
        path = a.cache / 'tx' / (s['signature'] + '.json')
        raw = path.read_bytes()
        raw_hashes[s['signature']] = hashlib.sha256(raw).hexdigest()
        tx = json.loads(raw)
        assert not tx['meta'].get('err')
        tm = tx['blockTime'] * 1000
        assert manifest['startMs'] <= tm <= manifest['endMs']
        pre = balances(tx['meta'].get('preTokenBalances', []))
        post = balances(tx['meta'].get('postTokenBalances', []))
        for mint, token in cohort.items():
            delta = post[(wallet, mint)] - pre[(wallet, mint)]
            if not delta:
                continue
            others = {o for o, m in pre.keys() | post.keys() if m == mint and o != wallet}
            candidates = []
            for owner in others:
                dt = post[(owner, mint)] - pre[(owner, mint)]
                ds = (post[(owner, wsol)] - pre[(owner, wsol)]) / 1e9
                if dt * delta < 0 and ds * delta > 0 and .9 <= abs(delta / dt) <= 1.1:
                    candidates.append((owner, ds))
            g = pools.get(mint, {})
            known = [v for v in candidates if v[0] == g.get('pool')]
            chosen = known[0] if len(known) == 1 else candidates[0] if len(candidates) == 1 else None
            if chosen is None:
                instructions = tx['transaction']['message']['instructions'] + [ins for group in tx['meta'].get('innerInstructions', []) for ins in group['instructions']]
                burned = 0
                for ins in instructions:
                    parsed = ins.get('parsed')
                    if not isinstance(parsed, dict) or parsed.get('type') not in ['burn', 'burnChecked']:
                        continue
                    info = parsed.get('info', {})
                    if info.get('authority') == wallet and info.get('mint') == mint:
                        burned += int(info.get('amount') or info.get('tokenAmount', {}).get('amount') or 0)
                if delta < 0 and burned == -delta:
                    non_swaps.append({'wallet': wallet, 'mint': mint, 'signature': s['signature'], 'timeMs': tm, 'burnedTokensRaw': burned, 'action': 'BURN_NOT_SELL'})
                    continue
                unresolved.append({'wallet': wallet, 'mint': mint, 'signature': s['signature'], 'timeMs': tm,
                    'tokenDeltaRaw': delta, 'counterparties': candidates})
                continue
            pool, ds = chosen
            start = g.get('poolStartMs')
            drain = g.get('verifiedDrain') or {}
            events.append({'wallet': wallet, 'mint': mint, 'symbol': token['symbol'],
                'paperOutcome': token['outcome'], 'timeMs': tm, 'slot': tx['slot'],
                'signature': s['signature'], 'action': 'BUY' if delta > 0 else 'SELL',
                'sol': abs(ds), 'tokenDeltaRaw': delta, 'pool': pool,
                'poolStartKnown': start is not None,
                'ageSec': (tm - start) / 1000 if start is not None else None,
                'beforePaperEntry': tm < token['lane5EntryMs'],
                'duringPaperPosition': token['lane5EntryMs'] <= tm < token['lane5ExitMs'],
                'beforePaperExit': tm < token['lane5ExitMs'],
                'beforeVerifiedDrain': tm < drain['timeMs'] if drain else None})
rows = []
for c in manifest['coverage']:
    wallet = c['wallet']
    for mint, token in cohort.items():
        es = [e for e in events if e['wallet'] == wallet and e['mint'] == mint]
        buys = [e for e in es if e['action'] == 'BUY']
        un = [e for e in unresolved if e['wallet'] == wallet and e['mint'] == mint]
        first = min(buys, key=lambda e: (e['timeMs'], e['slot'])) if buys else None
        rows.append({'wallet': wallet, 'mint': mint, 'symbol': token['symbol'],
            'paperOutcome': token['outcome'], 'paperPnlPct': token['lane5Pnl'],
            'buyCount': len(buys), 'sellCount': len(es) - len(buys), 'unresolvedTokenChanges': len(un),
            'totalBuySol': sum(e['sol'] for e in buys), 'maxSingleBuySol': max((e['sol'] for e in buys), default=0),
            'firstBuyMs': first['timeMs'] if first else None,
            'firstBuyAgeSec': first['ageSec'] if first else None,
            'firstBuySecondsFromPaperEntry': (first['timeMs'] - token['lane5EntryMs']) / 1000 if first else None,
            'beforePaperEntry': any(e['beforePaperEntry'] for e in buys),
            'duringPaperPosition': any(e['duringPaperPosition'] for e in buys),
            'beforePaperExit': any(e['beforePaperExit'] for e in buys),
            'first90Seconds': any(e['ageSec'] is not None and 0 <= e['ageSec'] <= 90 for e in buys),
            'first20Seconds': any(e['ageSec'] is not None and 0 <= e['ageSec'] <= 20 for e in buys),
            'beforeVerifiedDrain': any(e['beforeVerifiedDrain'] for e in buys),
            'status': 'SWAP_FOUND' if buys else 'UNRESOLVED_TOKEN_CHANGE' if un else 'NO_BUY_FOUND_IN_COMPLETE_WALLET_HISTORY'})
summaries = []
for c in manifest['coverage']:
    wallet = c['wallet']; local = [r for r in rows if r['wallet'] == wallet]
    summary = {'wallet': wallet}
    for outcome, label in [('BOT_WIN', 'wins'), ('BOT_RUG_100', 'rugs'), ('BOT_LOSS', 'ordinaryLosses')]:
        group = [r for r in local if r['paperOutcome'] == outcome]
        summary[label] = {'totalTokens': len(group), 'boughtAnyTimeInSnapshot': sum(r['buyCount'] > 0 for r in group),
            'boughtBeforePaperEntry': sum(r['beforePaperEntry'] for r in group),
            'boughtBeforePaperExit': sum(r['beforePaperExit'] for r in group),
            'boughtDuringPaperPosition': sum(r['duringPaperPosition'] for r in group),
            'boughtWithinFirst90SecondsKnownPool': sum(r['first90Seconds'] for r in group),
            'boughtBeforeDrain': sum(r['beforeVerifiedDrain'] for r in group),
            'tokensWithUnresolvedChanges': sum(r['unresolvedTokenChanges'] > 0 for r in group)}
    summaries.append(summary)
union = {}
for outcome, label in [('BOT_WIN', 'wins'), ('BOT_RUG_100', 'rugs'), ('BOT_LOSS', 'ordinaryLosses')]:
    groups = [[r for r in rows if r['mint'] == mint] for mint, token in cohort.items() if token['outcome'] == outcome]
    union[label] = {'totalTokens': len(groups), **{key: sum(any(bool(r[key]) for r in group) for group in groups) for key in ['buyCount', 'beforePaperEntry', 'duringPaperPosition', 'beforePaperExit', 'first90Seconds']}}
report = {'candidateUnion': union, 'nonSwapBurns': non_swaps, 'startWib': base['startWib'], 'endWib': base['endWib'],
    'scope': 'Three named candidates HZ4c/GVas/EzBm, tested against all 25 wins, 8 paper rug losses, and 9 ordinary losses in frozen cohort.',
    'limitations': ['Candidates were selected after exploring seven winning controls; this is expanded retrospective coverage, not fresh predictive validation.',
    'No buy means no attributed swap in complete selected successful wallet history during the frozen snapshot. Unresolved token changes are separately reported.',
    'Paper outcome labels refer to bot exits. A paper winner may later lose its liquidity.',
    'Actual pool genesis remains unknown for the three previously whale-unlinked tokens; their purchases still count by mint and paper entry/exit time.',
    'This report tests the three named candidates, not every one of the 579 win-only wallets in the prior selected sample.',
    'SOL amounts are pool reserve changes, not wallet PnL or execution cost including fees.'],
    'coverage': [{k: v for k, v in c.items() if k != 'selected'} | {'selectedSuccessfulTransactions': len(c['selected'])} for c in manifest['coverage']],
    'summaries': summaries, 'rows': rows, 'events': events, 'unresolvedTokenChanges': unresolved,
    'provenance': {'rpc': 'https://solana-rpc.publicnode.com', 'cacheDirectory': str(a.cache),
        'scriptSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        'manifestSha256': hashlib.sha256((a.cache / 'manifest.json').read_bytes()).hexdigest(), 'rawTransactionSha256': raw_hashes}}
(a.report_dir / 'win-wallets-all-42-validation.json').write_text(json.dumps(report, indent=2))
with (a.report_dir / 'win-wallets-all-42-validation.csv').open('w', newline='') as stream:
    writer = csv.DictWriter(stream, fieldnames=list(rows[0]), lineterminator='\n')
    writer.writeheader(); writer.writerows(rows)
matrix = []
for mint, token in cohort.items():
    if token['outcome'] != 'BOT_WIN':
        continue
    item = {'symbol': token['symbol'], 'mint': mint, 'paperPnlPct': token['lane5Pnl']}
    for row in [r for r in rows if r['mint'] == mint]:
        prefix = row['wallet'][:4]
        for key in ['buyCount', 'totalBuySol', 'firstBuySecondsFromPaperEntry', 'beforePaperEntry', 'beforePaperExit']:
            item[prefix + '_' + key] = row[key]
    matrix.append(item)
with (a.report_dir / 'win-wallets-all-25-matrix.csv').open('w', newline='') as stream:
    writer = csv.DictWriter(stream, fieldnames=list(matrix[0]), lineterminator='\n')
    writer.writeheader(); writer.writerows(matrix)
print(json.dumps({'summaries': summaries, 'union': union, 'unresolvedCount': len(unresolved), 'burns': len(non_swaps)}, indent=2))
