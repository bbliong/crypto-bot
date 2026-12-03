#!/usr/bin/env python3
"""Offline join of frozen dip/bounce results, indexed wallet buys, and historical WS gates."""
import argparse
import collections
import csv
import hashlib
import html
import json
import math
import pathlib
import re
import statistics
from datetime import datetime, timedelta, timezone

WSOL = 'So11111111111111111111111111111111111111112'
WALLETS = {'WHALE': '3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34',
           'LEAD': 'F393sG5z8sjAWMTehMnpPizNKfkTYMoieXuYQRwrXyUk'}


def read_buys(root, tokens):
    events = collections.defaultdict(list)
    coverages = {}
    for role, wallet in WALLETS.items():
        coverage = json.loads((root / f'{role}-buy-coverage.json').read_text())
        assert coverage['complete'], f'Incomplete {role} pagination; missing buys must not be treated as zero'
        coverages[role] = coverage
        seen = set()
        for i in range(coverage['pages']):
            raw = json.loads((root / f'{role}-buys-{i}.json').read_text())
            assert raw['wallet'] == wallet and raw['body']['code'] == 0
            for a in raw['body']['data']['activities']:
                mint = a.get('token', {}).get('address')
                key = (a.get('tx_hash'), mint, a.get('event_type'))
                if key in seen:
                    continue
                seen.add(key)
                if mint not in tokens or a.get('event_type') != 'buy':
                    continue
                if a.get('quote_address') != WSOL:
                    continue
                sol = float(a['quote_amount'])
                if not math.isfinite(sol) or sol <= 0:
                    continue
                events[mint].append({'timeMs': int(a['timestamp']) * 1000, 'role': role,
                    'sol': sol, 'signature': a['tx_hash'], 'tokenAmount': float(a['token_amount'])})
    for values in events.values():
        values.sort(key=lambda e: (e['timeMs'], e['signature']))
    return events, coverages


def parse_gates(lines, tokens):
    """Assign anonymous gate metrics only when mint identity is unambiguous."""
    prefixes = {m[:8]: m for m in tokens}
    assert len(prefixes) == len(tokens)
    entries = []
    for line in lines:
        try:
            entries.append((float(line.split()[0]) * 1000, line))
        except (ValueError, IndexError):
            pass
    active = {}
    starts = {}
    result = collections.defaultdict(list)
    ambiguous = 0
    for i, (time, line) in enumerate(entries):
        active = {k: v for k, v in active.items() if time - v['startedAtMs'] <= 200_000}
        trigger = re.search(r'Mint Terdeteksi: ([1-9A-HJ-NP-Za-km-z]+).*Umur Pool: ([\d.]+)s', line)
        if trigger:
            starts[trigger[1][:8]] = time - float(trigger[2]) * 1000
        begin = re.search(r'\[WS TICK GATE\].*untuk ([1-9A-HJ-NP-Za-km-z]{8})', line)
        if begin:
            prefix = begin[1]
            active[prefix] = {'startedAtMs': time,
                'poolAtMs': starts.get(prefix) or (tokens.get(prefixes.get(prefix), {}).get('poolCreatedAtMs'))}
        values = re.search(r'uniqB=(\d+)(?:/18)?\s*\|\s*synBund=(\d+)\s*\|\s*addBuy=([\d.]+)(?:/8)? SOL\s*\|\s*net=([+\-\d.]+) SOL', line)
        if not values:
            continue
        # Successful entry logs identify the mint immediately after confirmation.
        explicit = []
        if '[WS BUNDLER CONFIRMED' in line:
            for next_time, next_line in entries[i + 1:i + 5]:
                if next_time - time > 2000:
                    break
                match = re.search(r'Token: .*\| Mint: ([1-9A-HJ-NP-Za-km-z]+)', next_line)
                if match:
                    explicit.append(match[1][:8])
        candidates = list(active)
        pool_age = re.search(r'pool (\d+)s', line)
        if pool_age:
            matches = [k for k, v in active.items() if v['poolAtMs'] is not None and
                       abs((time - v['poolAtMs']) / 1000 - int(pool_age[1])) <= 3]
            if matches:
                candidates = matches
        if len(set(explicit)) == 1:
            candidates = explicit[:1]
        if len(candidates) != 1:
            ambiguous += 1
            continue
        prefix = candidates[0]
        mint = prefixes.get(prefix)
        if mint:
            result[mint].append({'timeMs': time, 'uniqueBuyers': int(values[1]),
                'knownBundlers': int(values[2]), 'otherBuySol': float(values[3]),
                'netOtherSol': float(values[4]), 'confirmed': '[WS BUNDLER CONFIRMED' in line})
        if '[WS BUNDLER CONFIRMED' in line or '[WS GATE TIMEOUT' in line:
            active.pop(prefix, None)
    return result, ambiguous


def last_before(rows, cutoff):
    available = [r for r in rows if r['timeMs'] <= cutoff]
    return max(available, key=lambda r: r['timeMs']) if available else None


def median(values):
    xs = [v for v in values if v is not None]
    return statistics.median(xs) if xs else None


def bundler_snapshot(root, mint):
    file = root / f'bundler-stat-{mint}.json'
    if not file.exists():
        return None
    raw = json.loads(file.read_text())
    data = (raw.get('body') or {}).get('data') or {}
    count = data.get('bundler_count')
    if raw.get('status') != 200 or (raw.get('body') or {}).get('code') != 0 or not isinstance(count, int) or count < 0:
        return None
    return {'observedAtMs': raw['fetchedAtMs'], 'bundlerCount': count,
        'bundlerHoldRatioReported': data.get('bundler_hold_ratio'),
        'bundlerSwapQuoteAmountReported': data.get('bundler_swap_quote_amount')}


def spearman(pairs):
    def ranks(xs):
        ordered = sorted(range(len(xs)), key=lambda i: xs[i])
        out = [0.] * len(xs)
        i = 0
        while i < len(xs):
            j = i + 1
            while j < len(xs) and xs[ordered[j]] == xs[ordered[i]]:
                j += 1
            for k in ordered[i:j]:
                out[k] = (i + j - 1) / 2 + 1
            i = j
        return out
    if len(pairs) < 3:
        return None
    x, y = (ranks(list(v)) for v in zip(*pairs))
    if len(set(x)) <= 1 or len(set(y)) <= 1:
        return None
    return statistics.correlation(x, y)


def analyze(root):
    root = pathlib.Path(root)
    raw = root / 'flow-raw'
    source = json.loads((root / 'analysis.json').read_text())
    manifest = json.loads((root / 'manifest.json').read_text())
    tokens = {t['mint']: t for t in manifest['tokens']}
    buys, coverage = read_buys(raw, tokens)
    gates, ambiguous = parse_gates((raw / 'worker-journal.log').read_text().splitlines(), tokens)
    rows = []
    for r in source['rows']:
        mint = r['mint']
        start = r['poolCreatedAtMs'] or r['firstSeenAtMs']
        events = [e for e in buys[mint] if start - 5000 <= e['timeMs'] <= manifest['asOfMs']]
        p = r['pattern']
        dip_time = p.get('dip', {}).get('time') if p.get('dip') else None
        bounce_time = p.get('bounce', {}).get('time') if p.get('bounce') else None
        gate = next((g for g in gates[mint] if g['confirmed']), None)
        row = {'mint': mint, 'symbol': r['symbol'], 'pattern': p['status'], 'earlyCoverage':
            r['missingEarlySeconds'] is not None and r['missingEarlySeconds'] <= 10,
            'dropPct': p.get('dropPct'), 'reached90': r['reached90'],
            'laterChartCollapse': r['laterChartCollapse'], 'dipAtMs': dip_time, 'bounceAtMs': bounce_time,
            'gate': gate, 'gateBeforeDrop': last_before(gates[mint], dip_time - 1001) if dip_time else None,
            'gateAtBounce': last_before(gates[mint], bounce_time) if bounce_time else None,
            'gateSecondsAfterBounce': (gate['timeMs'] - bounce_time) / 1000 if gate and bounce_time else None}
        row['gmgnBundlerSnapshot'] = bundler_snapshot(raw, mint)
        row['firstBouncePeakBasePct'] = r.get('firstBouncePeakBasePct')
        for role in WALLETS:
            es = [e for e in events if e['role'] == role]
            early = [e for e in es if e['timeMs'] <= start + 60_000]
            first = early[0] if early else None
            row[role.lower()] = {'firstBuySol': first['sol'] if first else None,
                'firstBuyAtMs': first['timeMs'] if first else None,
                'firstBuyAgeSec': (first['timeMs'] - start) / 1000 if first else None,
                'firstBuySignature': first['signature'] if first else None,
                'buySolFirst60': sum(e['sol'] for e in early), 'buyCountFirst60': len(early),
                # Candle close is known at opening timestamp +1s. The strict
                # before-drop value excludes transactions from that same second.
                'buySolBeforeDrop': sum(e['sol'] for e in es if e['timeMs'] <= dip_time - 1001) if dip_time else None,
                'buySolAtBounce': sum(e['sol'] for e in es if e['timeMs'] <= bounce_time - 1000) if bounce_time else None}
            row[role.lower()]['rebuySolAtBounce'] = sum(e['sol'] for e in es
                if first and bounce_time and first['timeMs'] < e['timeMs'] <= bounce_time - 1000) if bounce_time else None
        rows.append(row)
    early = [r for r in rows if r['earlyCoverage']]
    def summarize(group):
        initial = [r['whale']['firstBuySol'] for r in group if r['whale']['firstBuySol'] is not None]
        gate = [r['gate'] for r in group if r['gate']]
        snapshots = [r['gmgnBundlerSnapshot'] for r in group if r['gmgnBundlerSnapshot']]
        out = {'tokens': len(group), 'whaleBuySeenFirst60': len(initial),
            'medianInitialWhaleSol': median(initial),
            'medianWhaleBuySolFirst60': median([r['whale']['buySolFirst60'] for r in group]),
            'medianWhaleRebuySolAtBounce': median([r['whale']['rebuySolAtBounce'] for r in group]),
            'whaleRebuyGe005SolAtBounce': sum((r['whale']['rebuySolAtBounce'] or 0) >= .05 for r in group),
            'medianInitialLeadSol': median([r['lead']['firstBuySol'] for r in group]),
            'leadBuySeenFirst60': sum(r['lead']['firstBuySol'] is not None for r in group),
            'gateCovered': len(gate), 'medianKnownBundlersAtGate': median([g['knownBundlers'] for g in gate]),
            'medianCombinedOtherBuySolAtGate': median([g['otherBuySol'] for g in gate]),
            'gateKnownBundlerDistribution': dict(collections.Counter(g['knownBundlers'] for g in gate))}
        # The GMGN snapshot is descriptive only: it was fetched after the frozen
        # trading window and must never be presented as an entry-time feature.
        out.update({'bundlerSnapshotCovered': len(snapshots),
            'medianGmgnBundlerCountNow': median([s['bundlerCount'] for s in snapshots]),
            'gmgnBundlerCountRangeNow': [min(s['bundlerCount'] for s in snapshots), max(s['bundlerCount'] for s in snapshots)] if snapshots else None})
        return out
    groups = {'bounceReached90': [r for r in early if r['pattern'] == 'BOUNCE' and r['reached90']],
        'weakBounce': [r for r in early if r['pattern'] == 'BOUNCE' and not r['reached90']],
        'collapseBeforeBounce': [r for r in early if r['pattern'] == 'COLLAPSE_BEFORE_BOUNCE'],
        'noEarlyDrop': [r for r in early if r['pattern'] == 'NO_EARLY_DROP']}
    eligible = groups['bounceReached90'] + groups['weakBounce'] + groups['collapseBeforeBounce']
    capital = []
    for low, high in [(0, 30), (30, 40), (40, 60), (60, 1000)]:
        cohort = [r for r in eligible if r['whale']['firstBuySol'] is not None and low <= r['whale']['firstBuySol'] < high]
        capital.append({'initialWhaleSolRange': [low, high], 'tokens': len(cohort),
            'reached90': sum(r['pattern'] == 'BOUNCE' and r['reached90'] for r in cohort),
            'laterChartCollapse': sum(r['laterChartCollapse'] for r in cohort)})
    pairs = [(r['whale']['firstBuySol'], r['dropPct']) for r in early
             if r['dropPct'] is not None and r['whale']['firstBuySol'] is not None]
    actual_capital = []
    for value in sorted({round(r['whale']['firstBuySol'], 2) for r in eligible if r['whale']['firstBuySol'] is not None}):
        cohort = [r for r in eligible if r['whale']['firstBuySol'] is not None and round(r['whale']['firstBuySol'], 2) == value]
        actual_capital.append({'firstBuySolRounded': value, 'tokens': len(cohort),
            'reached90': sum(r['reached90'] for r in cohort), 'laterChartCollapse': sum(r['laterChartCollapse'] for r in cohort),
            'firstPoolMs': min(tokens[r['mint']]['firstSeenAtMs'] for r in cohort),
            'lastPoolMs': max(tokens[r['mint']]['firstSeenAtMs'] for r in cohort)})
    summary = {'tokens': len(rows), 'earlyCoverage': len(early),
        'tokensWithWhaleBuys': sum(bool(buys[r['mint']]) and any(e['role'] == 'WHALE' for e in buys[r['mint']]) for r in rows),
        'gateCovered': sum(r['gate'] is not None for r in rows), 'ambiguousGateLogRowsExcluded': ambiguous,
        'groups': {key: summarize(group) for key, group in groups.items()}, 'capitalBucketsEarlyDrop': capital,
        'initialCapitalValuesEarlyDrop': actual_capital,
        'bundlerSnapshotsCovered': sum(r['gmgnBundlerSnapshot'] is not None for r in rows),
        'gmgnBundlerCountNowVsFirstBouncePeakSpearman': {'n': len([r for r in early if r['pattern'] == 'BOUNCE' and r['gmgnBundlerSnapshot']]),
            'rho': spearman([(r['gmgnBundlerSnapshot']['bundlerCount'], r['firstBouncePeakBasePct']) for r in early if r['pattern'] == 'BOUNCE' and r['gmgnBundlerSnapshot']])},
        'initialWhaleSolVsFirstDropSpearman': {'n': len(pairs), 'rho': spearman(pairs)},
        'bouncePatternsGateBeforeBounce': sum(r['gateAtBounce'] is not None for r in rows if r['pattern'] == 'BOUNCE')}
    observed_times = [r['gmgnBundlerSnapshot']['observedAtMs'] for r in rows if r['gmgnBundlerSnapshot']]
    summary['gmgnBundlerSnapshotTimeRange'] = [min(observed_times), max(observed_times)] if observed_times else None
    result = {'summary': summary, 'rows': rows, 'walletCoverage': coverage,
        'method': {'window': [manifest['fromMs'], manifest['asOfMs']], 'wallets': WALLETS,
            'amount': 'GMGN indexed BUY quote_amount in SOL; gross purchases, not net holdings or net SOL flow. Only two named wallets.',
            'initial': 'First indexed BUY within pool start -5s to +60s. No buy in that interval is null, not a fabricated first buy of zero.',
            'bundlers': 'Two separate measures: GMGN bundler_count snapshot fetched now, and distinct watchlist wallets labelled BUNDLER seen by historical WS gates. Neither is a count of independent people or proof of common ownership.',
            'timing': 'Before-drop buys exclude transactions in the first decline candle second. At-bounce buys include the candle-forming second; historical receipt latency is unknown.',
            'limitations': ['Retrospective association on the same prior frozen 56-token cohort; not a validated entry filter.',
                'Candle and wallet activity can refer to different pools; transaction hashes are retained but amounts have not been independently redecoded from RPC.',
                'Wallet pagination completeness refers to the indexed API, not proof every on-chain trade was indexed.',
                'Gate counts are often measured after rebound starts and cannot be backdated into the first-bounce decision.',
                'GMGN bundler counts were fetched after the frozen window. They may include later participants and cannot be used as historical entry-time features.',
                'Zero WS gate bundlers means none seen since subscription, not zero bundlers throughout the token lifetime.',
                'The watched whale and GMGN bundler category may overlap. Their volumes must not be added as separate capital.',
                'Gross buys can include rebuys after sells. Zero observed lead buys does not exclude LP creation or other activity.']},
        'provenance': {f.name: hashlib.sha256(f.read_bytes()).hexdigest() for f in raw.glob('*.json')},
        'journalSha256': hashlib.sha256((raw / 'worker-journal.log').read_bytes()).hexdigest()}
    (root / 'flow-analysis.json').write_text(json.dumps(result, ensure_ascii=False, indent=2))
    with (root / 'flow-tokens.csv').open('w', newline='') as f:
        columns = ['symbol', 'mint', 'earlyCoverage', 'pattern', 'dropPct', 'reached90', 'laterChartCollapse',
            'whaleInitialSol', 'whaleFirstBuyAgeSec', 'whaleSolBeforeDrop', 'whaleSolAtBounce', 'whaleBuySolFirst60',
            'leadInitialSol', 'leadBuySolFirst60', 'gmgnBundlerCountNow', 'gmgnBundlerObservedAtMs', 'whaleRebuySolAtBounce',
            'knownBundlersAtGate', 'combinedOtherBuySolAtGate', 'gateSecondsAfterBounce', 'knownBundlersAtBounce']
        writer = csv.DictWriter(f, fieldnames=columns)
        writer.writeheader()
        for r in rows:
            row = {k: r.get(k) for k in columns}
            row.update(whaleInitialSol=r['whale']['firstBuySol'], whaleFirstBuyAgeSec=r['whale']['firstBuyAgeSec'],
                whaleSolBeforeDrop=r['whale']['buySolBeforeDrop'], whaleSolAtBounce=r['whale']['buySolAtBounce'],
                whaleBuySolFirst60=r['whale']['buySolFirst60'], leadInitialSol=r['lead']['firstBuySol'], leadBuySolFirst60=r['lead']['buySolFirst60'],
                gmgnBundlerCountNow=(r['gmgnBundlerSnapshot'] or {}).get('bundlerCount'),
                gmgnBundlerObservedAtMs=(r['gmgnBundlerSnapshot'] or {}).get('observedAtMs'),
                whaleRebuySolAtBounce=r['whale']['rebuySolAtBounce'],
                knownBundlersAtGate=(r['gate'] or {}).get('knownBundlers'), combinedOtherBuySolAtGate=(r['gate'] or {}).get('otherBuySol'),
                knownBundlersAtBounce=(r['gateAtBounce'] or {}).get('knownBundlers'))
            writer.writerow(row)
    def fmt(value, digits=2):
        return '—' if value is None else f'{value:,.{digits}f}'
    def wib(ms):
        return datetime.fromtimestamp(ms / 1000, timezone(timedelta(hours=7))).strftime('%d/%m/%Y %H:%M:%S')
    def esc(text):
        return html.escape(str(text))
    labels = {'bounceReached90': 'Pantulan mencapai ≥90% base', 'weakBounce': 'Pantulan belum mencapai 90% base',
              'collapseBeforeBounce': 'Ambruk sebelum pantulan', 'noEarlyDrop': 'Tidak terlihat penurunan awal'}
    summary_tr = ''.join(f'<tr><td>{labels[key]}</td><td>{g["tokens"]}</td><td>{fmt(g["medianInitialWhaleSol"])}</td><td>{fmt(g["medianGmgnBundlerCountNow"],0)}</td><td>{fmt(g["medianWhaleRebuySolAtBounce"])}</td></tr>' for key, g in summary['groups'].items())
    rows_tr = ''.join(f'<tr><td>{esc(r["symbol"])}<br><a href="https://gmgn.ai/sol/token/{r["mint"]}">{r["mint"][:8]}…{r["mint"][-4:]}</a></td><td>{fmt(r["whale"]["firstBuySol"])}</td><td>{fmt(r["whale"]["buySolFirst60"])}</td><td>{fmt(r["whale"]["rebuySolAtBounce"])}</td><td>{fmt(r["lead"]["firstBuySol"])}</td><td>{fmt((r["gmgnBundlerSnapshot"] or {}).get("bundlerCount"),0)}</td><td>{fmt((r["gate"] or {}).get("knownBundlers"),0)}</td><td>{fmt(r["gateSecondsAfterBounce"],1)}</td><td>{"Ya" if r["reached90"] else "Tidak teramati"}</td><td>{"Cukup" if r["earlyCoverage"] else "Awal terlambat"}</td></tr>' for r in rows)
    (root / 'flow-report.html').write_text(f'''<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Whale dan bundler pada pantulan pertama</title><style>body{{font:16px/1.6 system-ui;max-width:1200px;margin:24px auto;padding:0 18px;background:#f6f8fc;color:#182738}}h1{{font-size:25px}}a{{color:#1b5cb4}}table{{border-collapse:collapse;background:white;width:100%;font-size:14px}}th,td{{padding:12px;border-bottom:1px solid #dbe2ed;text-align:left;vertical-align:top}}th{{background:#e4edf9;white-space:nowrap}}.table{{overflow:auto;margin:18px 0}}.note{{padding:16px;background:#fff0cb;border-radius:10px}}</style><h1>Whale masuk berapa SOL, dan jumlah bundler</h1><p>Token dari {wib(manifest['fromMs'])} sampai {wib(manifest['asOfMs'])} WIB; sama dengan 56 token pada riset pantulan pertama.</p><p>Wallet whale: <code>{WALLETS['WHALE']}</code>; lead: <code>{WALLETS['LEAD']}</code>. Pembelian awal adalah BUY pertama yang terindeks dari 5 detik sebelum pool sampai umur 60 detik. Pembelian adalah jumlah SOL bruto, belum dikurangi penjualan. Transaksi dengan quote selain SOL tidak dihitung.</p><p class="note"><b>Penting:</b> jumlah bundler GMGN diambil pada {wib(min(observed_times))}–{wib(max(observed_times))} WIB, setelah kejadian. Ini hubungan retrospektif, bukan jumlah yang dipastikan sudah diketahui sebelum entry. Token yang hidup lebih lama juga dapat mengumpulkan lebih banyak bundler. Jumlah bundler WS adalah ukuran berbeda: wallet daftar pantauan yang terlihat sejak subscription; 0 tidak berarti tidak ada bundler sepanjang umur token.</p><div class="table"><table><thead><tr><th>Kelompok dengan awal cukup</th><th>Token</th><th>Median whale awal (SOL)</th><th>Median bundler GMGN sekarang</th><th>Median beli ulang whale sampai pantulan (SOL)</th></tr></thead><tbody>{summary_tr}</tbody></table></div><p>Untuk penurunan awal yang teramati: kelompok whale awal 50 SOL mencapai 90% base pada 15/15 token; kelompok 84,99 SOL pada 10/16 token. Angka ini belum merupakan win rate profit paper atau jaminan harga sell tersedia. Dari 15 token kelompok 50 SOL, 9 kemudian jatuh sampai ≤5% base.</p><p>Jumlah bundler tersedia untuk {summary['bundlerSnapshotsCovered']}/56 token. Wallet buy pagination selesai: whale {coverage['WHALE']['pages']} halaman dan lead {coverage['LEAD']['pages']} halaman; kelengkapan indeks API tidak menjamin semua aktivitas blockchain terindeks. Kepemilikan whale, whale lain yang tidak dipantau, dan afiliasi seluruh wallet tidak disimpulkan dari data ini.</p><p><a href="flow-tokens.csv">CSV semua token dan alamat lengkap</a> · <a href="flow-analysis.json">Hasil, metode dan bukti hash</a> · <a href="report.html">Riset pola harga sebelumnya</a></p><div class="table"><table><thead><tr><th>Token</th><th>Whale awal SOL</th><th>Total BUY whale 60s SOL</th><th>Beli ulang sampai pantulan SOL</th><th>Lead awal SOL</th><th>Bundler GMGN sekarang</th><th>Bundler WS saat gate</th><th>Gate setelah pantulan (detik; negatif = sebelum)</th><th>Capai 90% base</th><th>Data awal</th></tr></thead><tbody>{rows_tr}</tbody></table></div></html>''')
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('research_directory', type=pathlib.Path)
    analyze(parser.parse_args().research_directory)
