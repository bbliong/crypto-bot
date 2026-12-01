#!/usr/bin/env python3
"""Offline pool-observed holder growth; unknown affiliation never means verified retail."""
import argparse, collections, csv, hashlib, json, statistics
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('cache', type=Path)
parser.add_argument('flow_cache', type=Path)
parser.add_argument('report_dir', type=Path)
args = parser.parse_args()
manifest = json.loads((args.cache / 'manifest.json').read_text())
flow = json.loads((args.report_dir / 'rugpull-fund-flow-analysis.json').read_text())
snapshot = json.loads((args.flow_cache / 'classification-snapshot.json').read_text())
pools = {r['mint']: r for r in json.loads((args.report_dir / 'same-age-investigation.json').read_text())['poolOutcomes']}
whale = '3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34'
lead = 'F393sG5z8sjAWMTehMnpPizNKfkTYMoieXuYQRwrXyUk'
wsol = 'So11111111111111111111111111111111111111112'
excluded = {whale, lead}
for values in flow['classification'].values():
    excluded.update(values)
for group in ['bundlers', 'devs', 'relayers']:
    excluded.update(w['addr'] for w in snapshot.get(group, []))
for g in pools.values():
    excluded.update(v for v in [g.get('pool'), g.get('creator'), (g.get('verifiedDrain') or {}).get('signer')] if v)
for funding in flow['fundingPaths8Rugs']:
    for transfer in funding['transfers']:
        excluded.update([transfer['from'], transfer['to']])

rows, coverage, evidence = [], [], {}
for case in manifest:
    mint = case['mint']; g = pools[mint]; start = g['poolStartMs']
    drain_age = (g.get('verifiedDrain') or {}).get('ageSec')
    # Only the contiguous first 90 seconds. No interpolation over later gaps.
    end_age = min(90, drain_age - 1 if drain_age else 90)
    assert case['startMs'] <= start and case['endMs'] >= start + end_age * 1000
    assert case['paginationComplete']
    points = sorted(set([a for a in [10, 20, 30, 45, 60, 90] if a <= end_age] + [end_age]))
    observations, buys, ambiguous = [], [], 0
    selected = sorted(case['selected'], key=lambda s: (s['slot'], s['transactionIndex']))
    for sig in selected:
        path = args.cache / 'tx' / (sig['signature'] + '.json')
        tx = json.loads(path.read_text())
        if tx['meta'].get('err') or tx['blockTime'] * 1000 > start + end_age * 1000:
            continue
        tm = tx['blockTime'] * 1000
        assert tm >= start
        keys = [k if isinstance(k, str) else k['pubkey'] for k in tx['transaction']['message']['accountKeys']]
        pre = {b['accountIndex']: b for b in tx['meta'].get('preTokenBalances', []) if b['mint'] == mint}
        post = {b['accountIndex']: b for b in tx['meta'].get('postTokenBalances', []) if b['mint'] == mint}
        for ix in pre.keys() | post.keys():
            b = post.get(ix) or pre[ix]
            owner = b.get('owner')
            if owner:
                observations.append((tm, tx['slot'], sig['transactionIndex'], keys[ix], owner,
                    int(post[ix]['uiTokenAmount']['amount']) / 10**post[ix]['uiTokenAmount']['decimals'] if ix in post else 0))
        def owner_bal(bs, token):
            out = collections.defaultdict(float)
            for b in bs:
                if b['mint'] == token:
                    out[b.get('owner')] += int(b['uiTokenAmount']['amount']) / 10**b['uiTokenAmount']['decimals']
            return out
        b0 = owner_bal(tx['meta'].get('preTokenBalances', []), mint)
        b1 = owner_bal(tx['meta'].get('postTokenBalances', []), mint)
        s0 = owner_bal(tx['meta'].get('preTokenBalances', []), wsol)
        s1 = owner_bal(tx['meta'].get('postTokenBalances', []), wsol)
        ds = s1[case['pool']] - s0[case['pool']]
        dt = b1[case['pool']] - b0[case['pool']]
        logs = ' '.join(tx['meta'].get('logMessages') or [])
        if any('Instruction: ' + op in logs for op in ['CreatePool', 'Withdraw', 'Deposit']):
            continue
        if ds <= 0 or dt >= 0:
            continue
        candidates = [(o, b1[o] - b0[o]) for o in b0.keys() | b1.keys() if o != case['pool'] and b1[o] > b0[o]]
        if not candidates:
            ambiguous += 1; continue
        maker, delta = max(candidates, key=lambda v: v[1])
        if not .9 <= abs(delta / dt) <= 1.1:
            ambiguous += 1; continue
        buys.append({'timeMs': tm, 'wallet': maker, 'sol': ds, 'signature': sig['signature']})
    observations.sort(key=lambda v: v[:3])
    for age in points:
        cutoff = start + age * 1000
        accounts = {}
        for tm, slot, index, account, owner, amount in observations:
            if tm <= cutoff:
                accounts[account] = (owner, amount)
        balances = collections.defaultdict(float)
        for owner, amount in accounts.values():
            balances[owner] += amount
        observed = [b for b in buys if b['timeMs'] <= cutoff]
        unknown = [b for b in observed if b['wallet'] not in excluded]
        first = {}
        for b in unknown:
            first[b['wallet']] = min(first.get(b['wallet'], b['timeMs']), b['timeMs'])
        positive = {o for o in first if balances[o] > 0}
        non_dust = {o for o in first if balances[o] >= 1}
        meaningful = {b['wallet'] for b in unknown if b['sol'] >= .1}
        recent = {o for o, tm in first.items() if cutoff - 10000 < tm <= cutoff}
        prior = {o for o, tm in first.items() if cutoff - 20000 < tm <= cutoff - 10000}
        row = {'mint': mint, 'symbol': g['symbol'], 'paperOutcome': g['outcome'],
            'drainAgeSec': drain_age, 'ageSec': age, 'cutoffMs': cutoff,
            'unclassifiedUniqueBuyers': len(first), 'unclassifiedObservedPositiveHolders': len(positive),
            'unclassifiedObservedHoldersGe1Token': len(non_dust),
            'unclassifiedBuyersGe01Sol': len(meaningful),
            'unclassifiedBuyersGe01SolStillPositive': len(meaningful & positive),
            'unclassifiedBuyersLast10s': len(recent), 'unclassifiedBuyersPrevious10s': len(prior),
            'excludedKnownUniqueBuyers': len({b['wallet'] for b in observed if b['wallet'] in excluded})}
        assert row['unclassifiedObservedPositiveHolders'] <= row['unclassifiedUniqueBuyers']
        rows.append(row)
        if age == end_age:
            evidence[mint] = {'unknownBuyers': sorted(first), 'unknownPositiveObservedHolders': sorted(positive)}
    coverage.append({'mint': mint, 'contiguousObservedUntilAgeSec': end_age,
        'selectedTransactions': len(selected), 'ambiguousBuysExcluded': ambiguous})
summary = []
for age in [20, 30, 45, 60, 90]:
    for outcome in ['BOT_RUG_100', 'BOT_WIN', 'BOT_LOSS']:
        group = [r for r in rows if r['ageSec'] == age and r['paperOutcome'] == outcome]
        if group:
            summary.append({'ageSec': age, 'paperOutcome': outcome, 'count': len(group),
                **{'median_' + k: statistics.median(r[k] for r in group) for k in [
                'unclassifiedUniqueBuyers', 'unclassifiedObservedPositiveHolders',
                'unclassifiedBuyersGe01SolStillPositive', 'unclassifiedBuyersLast10s']}})
rug_mints = {r['mint'] for r in rows if r['paperOutcome'] == 'BOT_RUG_100'}
repeat = collections.Counter(w for mint, item in evidence.items() if mint in rug_mints for w in item['unknownBuyers'])
recurrence = {'distinctUnknownBuyersAcrossEightRugs': len(repeat),
    'appearedInAtLeastTwoRugs': sum(n >= 2 for n in repeat.values()),
    'appearedInAtLeastFourRugs': sum(n >= 4 for n in repeat.values()),
    'appearedInAllEightRugs': sum(n == 8 for n in repeat.values()),
    'interpretation': 'Repeated activity is not proof of syndicate membership; independent bots also trade multiple tokens.'}
report = {'crossTokenRecurrence': recurrence, 'windowStartWib': '2026-11-30 22:00:00', 'windowEndWib': '2026-12-01 09:01:07',
    'definition': 'Distinct buyers not in the frozen known network; holder proxy is their latest observed positive token-account balance across selected same-pool transactions.',
    'limitations': ['Unknown affiliation is not proof a wallet is independent, human, or non-syndicate.',
    'Pool transactions do not capture all transfers or activity in other pools. Positive balances are last observed, not historical full-mint holder snapshots.',
    'Each wallet is counted once; multiple wallets can be controlled by one entity.',
    'Classification is retrospective; known MEV is also excluded, although it is not necessarily part of the syndicate.',
    'First-90-second contiguous coverage only, ending at least one second before pool drain. Longer lifetimes are not interpolated.',
    'Same blockTime second as drain is omitted; exact transaction order within included slots uses transactionIndex.',
    'Seven winning controls and one ordinary loss were selected in prior research, not randomly sampled.'],
    'excludedWalletCount': len(excluded), 'excludedWallets': sorted(excluded), 'coverage': coverage,
    'rows': rows, 'summaries': summary, 'walletEvidenceAtLastCheckpoint': evidence,
    'scriptSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
(args.report_dir / 'unclassified-holder-growth.json').write_text(json.dumps(report, indent=2))
with (args.report_dir / 'unclassified-holder-growth.csv').open('w', newline='') as stream:
    writer = csv.DictWriter(stream, fieldnames=list(rows[0]), lineterminator='\n')
    writer.writeheader(); writer.writerows(rows)
print(json.dumps({'summaries': summary, 'coverage': coverage}, indent=2))
