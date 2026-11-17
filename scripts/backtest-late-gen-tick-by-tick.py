#!/usr/bin/env python3
import gzip
import json
import os
import sys

def run_backtest():
    cache_path = 'reports/profit4-patterns-2026-10-10/runner-cache.json.gz'
    analysis_path = 'reports/profit4-patterns-2026-10-10/same-name-analysis.json'

    if not os.path.exists(cache_path) or not os.path.exists(analysis_path):
        print("Data files not found!")
        sys.exit(1)

    print("Loading tick cache and analysis...")
    with gzip.open(cache_path, 'rt') as f:
        cache = json.load(f)

    with open(analysis_path) as f:
        analysis = json.load(f)

    tokens_by_mint = {t['mint']: t for t in cache['tokens']}
    rows = [r for r in analysis['rows'] if r.get('eligible') and r.get('label')]

    print(f"Loaded {len(rows)} eligible tokens with {len(tokens_by_mint)} full tick series.\n")

    stake = 20.0
    sl_pct = 15.0  # Stop Loss -15%
    fee_pct = 1.0  # 1% swap fee roundtrip

    def simulate_token_ticks(r, tp_pct):
        mint = r['mint']
        token = tokens_by_mint.get(mint)
        if not token:
            return None

        series = token.get('series', [])
        anchorAt = r['anchorAt']
        entry_price = r['entryPrice']

        # Get ticks strictly after entry decision (walk-forward)
        ticks = [b for b in series if b['at'] >= anchorAt]
        if not ticks:
            return None

        # Check tick by tick
        for b in ticks:
            p = b['p']
            gain_pct = (p - entry_price) / entry_price * 100.0
            dur_sec = (b['at'] - anchorAt) / 1000.0

            # TP hit
            if gain_pct >= tp_pct:
                net_gain = tp_pct - fee_pct
                pnl = stake * (net_gain / 100.0)
                return {
                    'mint': mint,
                    'symbol': r['symbol'],
                    'outcome': 'WIN',
                    'reason': f'TP_{tp_pct}%_HIT',
                    'dur_sec': dur_sec,
                    'hit_price': p,
                    'entry_price': entry_price,
                    'pnl': pnl,
                    'gain_pct': gain_pct
                }
            # SL hit
            elif gain_pct <= -sl_pct:
                net_loss = -sl_pct - fee_pct
                pnl = stake * (net_loss / 100.0)
                return {
                    'mint': mint,
                    'symbol': r['symbol'],
                    'outcome': 'LOSS',
                    'reason': 'STOP_LOSS_15%',
                    'dur_sec': dur_sec,
                    'hit_price': p,
                    'entry_price': entry_price,
                    'pnl': pnl,
                    'gain_pct': gain_pct
                }
            # Timeout at 180s (3 minutes)
            elif dur_sec >= 180.0:
                net_res = gain_pct - fee_pct
                pnl = stake * (net_res / 100.0)
                outcome = 'WIN' if net_res > 0 else 'LOSS'
                return {
                    'mint': mint,
                    'symbol': r['symbol'],
                    'outcome': outcome,
                    'reason': 'TIMEOUT_180S',
                    'dur_sec': dur_sec,
                    'hit_price': p,
                    'entry_price': entry_price,
                    'pnl': pnl,
                    'gain_pct': gain_pct
                }

        # If series ended before 180s
        last_b = ticks[-1]
        last_gain = (last_b['p'] - entry_price) / entry_price * 100.0
        dur_sec = (last_b['at'] - anchorAt) / 1000.0
        net_res = last_gain - fee_pct
        pnl = stake * (net_res / 100.0)
        outcome = 'WIN' if net_res > 0 else 'LOSS'
        return {
            'mint': mint,
            'symbol': r['symbol'],
            'outcome': outcome,
            'reason': 'END_OF_TICKS',
            'dur_sec': dur_sec,
            'hit_price': last_b['p'],
            'entry_price': entry_price,
            'pnl': pnl,
            'gain_pct': last_gain
        }

    # Evaluate multiple TP targets: +15%, +30%, +50%
    for tp in [15.0, 30.0, 50.0]:
        print(f"\n{'='*95}")
        print(f"🎯 PENGUJIAN TICK-BY-TICK TARGET TAKE PROFIT: +{tp:.0f}% (Stop Loss: -15%, Stake: ${stake:.0f})")
        print(f"{'='*95}")

        # Strategy 1: Baseline (Masuk semua tanpa filter generasi)
        # Strategy 2: Late Gen Only (Hanya koin dengan dumps >= 2)
        # Strategy 3: Golden Combined (Late Gen >= 2 ATAU Koin Unik; Tolak Gen 2 dengan dumps == 1)
        # Strategy 4: Naive Gen 2 (Hanya masuk di Gen 2 / dumps == 1)

        strats = [
            ("1. BASELINE (Semua Koin Masuk)", lambda r: True),
            ("2. NAIVE GEN 2 (Hanya Masuk di Gen 2, Dumps=1)", lambda r: r['trailingKnownDumps'] == 1),
            ("3. LATE GEN ONLY (Hanya Masuk di Gen 3+, Dumps>=2) ⭐", lambda r: r['trailingKnownDumps'] >= 2),
            ("4. GOLDEN COMBINED (Late Gen >=2 + Koin Unik, Tolak Gen 2) 🏆", lambda r: r['trailingKnownDumps'] >= 2 or r['priorStatus'] == 'NO_PRIOR_NAME'),
        ]

        print(f"{'Strategi':<55} | {'N':<3} | {'Wins':<5} | {'Loss':<5} | {'WinRate':<8} | {'PnL Total':<11} | {'Avg/Trade'}")
        print("-" * 95)

        for name, filter_fn in strats:
            candidates = [r for r in rows if filter_fn(r)]
            trade_results = []
            for r in candidates:
                res = simulate_token_ticks(r, tp)
                if res:
                    trade_results.append(res)

            n_trades = len(trade_results)
            wins = sum(1 for t in trade_results if t['outcome'] == 'WIN')
            losses = sum(1 for t in trade_results if t['outcome'] == 'LOSS')
            tot_pnl = sum(t['pnl'] for t in trade_results)
            wr = (wins / n_trades * 100) if n_trades > 0 else 0
            avg_pnl = tot_pnl / n_trades if n_trades > 0 else 0

            print(f"{name:<55} | {n_trades:3d} | {wins:5d} | {losses:5d} | {wr:7.1f}% | ${tot_pnl:+9.2f} | ${avg_pnl:+6.2f}")

    # Detailed Trade Log for Strategy 3 & Strategy 4 at TP +30%
    print(f"\n\n{'='*95}")
    print(f"📜 DETAIL AUDIT TRADE TICK-BY-TICK STRATEGI LATE-GEN (Dumps >= 2) @ TP +30%")
    print(f"{'='*95}")
    print(f"{'Symbol':<12} | {'Mint':<10} | {'Dumps':<6} | {'Hasil':<6} | {'Durasi':<8} | {'PnL ($)':<9} | {'Peak Gain':<10} | {'Alasan Exit'}")
    print("-" * 95)

    late_gen_rows = [r for r in rows if r['trailingKnownDumps'] >= 2]
    for r in late_gen_rows:
        res = simulate_token_ticks(r, 30.0)
        if not res: continue
        sym = r['symbol']
        mint = r['mint'][:8]
        d = r['trailingKnownDumps']
        outcome = res['outcome']
        dur = f"{res['dur_sec']:.1f}s"
        pnl = f"${res['pnl']:+.2f}"
        peak = f"{res['gain_pct']:+.1f}%"
        reason = res['reason']
        badge = "🟢 WIN " if outcome == 'WIN' else "🔴 LOSS"
        print(f"{sym:<12} | {mint:<10} | {d:5d}  | {badge} | {dur:<8} | {pnl:<9} | {peak:<10} | {reason}")

if __name__ == '__main__':
    run_backtest()
