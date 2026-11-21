#!/usr/bin/env python3
import json
from collections import defaultdict

def run_comprehensive_escalation_backtest():
    with open('data/smartmoney-native-events.jsonl') as f:
        native_events = [json.loads(line) for line in f]

    events_by_mint = defaultdict(list)
    for e in native_events:
        events_by_mint[e['mint']].append(e)

    for m in events_by_mint:
        events_by_mint[m].sort(key=lambda x: x['timestamp'])

    all_conv = []
    for fname in ['data/smartmoney-convergence-events.jsonl.bak_1795249851151', 'data/smartmoney-convergence-events.jsonl']:
        try:
            with open(fname) as f:
                for line in f:
                    if line.strip():
                        all_conv.append(json.loads(line))
        except FileNotFoundError:
            pass

    # Sort chronologically and determine token generation (count of redeployments for same symbol)
    all_conv.sort(key=lambda x: x['detectedAt'])
    sym_counts = defaultdict(int)
    for c in all_conv:
        sym = c['symbol'].upper().strip()
        sym_counts[sym] += 1
        c['gen'] = sym_counts[sym]

    print(f"Total historical convergence events: {len(all_conv)}")

    # Simulation engine for the Escalation Model
    def test_smartmoney_escalation_model(
        min_gen=2,               # Minimal Generasi (Gen >= 2 untuk Zero Rugpull)
        grace_sec=15,            # Masa pantau (15 detik)
        min_surge_pct=3.0,       # Minimal harga naik +3% di akhir masa pantau
        max_fomo_cap_pct=35.0,   # Maksimal kenaikan +35% agar tidak beli di pucuk
        tp_pct=20.0,             # Take Profit +20%
        sl_pct=12.0,             # Stop Loss -12%
        trailing_trigger=8.0,    # Trailing profit aktif jika ROI sempat >= +8%
        trailing_giveback=4.0,   # Kunci profit jika turun 4% dari peak
        timeout_sec=45           # Timeout 45 detik
    ):
        stake_usd = 5.0
        round_trip_fee_pct = 1.0

        trades = []
        filtered_gen = 0
        filtered_toxic = 0
        filtered_sells = 0
        filtered_stagnant = 0
        filtered_fomo = 0

        for c in all_conv:
            m = c['mint']
            t0 = c['detectedAt']
            p0 = c.get('latestPriceUsd', c.get('avgPriceUsd', 0))
            if p0 <= 0: continue

            # 1. Filter Generasi (Zero-Rug Rule)
            if c['gen'] < min_gen:
                filtered_gen += 1
                continue

            # 2. Filter Toxic Tags (Anti-Wash, Anti-Sandwich, Anti-Fomo)
            tags = set(tg.lower() for tr in c.get('trades', []) for tg in tr.get('tags', []))
            if 'wash_trader' in tags or 'sandwich_bot' in tags or 'fomo' in tags:
                filtered_toxic += 1
                continue

            # 3. Masa Pantau Grace Window (15 detik)
            ev_list = events_by_mint.get(m, [])
            t_entry = t0 + grace_sec * 1000
            grace_events = [e for e in ev_list if t0 <= e['timestamp'] <= t_entry]

            # Batal jika ada Smart Money yang SELL di masa pantau
            grace_sells = [e for e in grace_events if e['side'] == 'sell']
            if grace_sells:
                filtered_sells += 1
                continue

            # Hitung harga di akhir masa pantau
            grace_prices = [e['priceUsd'] for e in grace_events if e['priceUsd'] > 0]
            p_entry = grace_prices[-1] if grace_prices else p0

            surge = (p_entry - p0) / p0 * 100.0
            if surge < min_surge_pct:
                filtered_stagnant += 1
                continue
            if surge > max_fomo_cap_pct:
                filtered_fomo += 1
                continue

            # === ENTRY EKSEKUSI PADA DETIK KE-15 ===
            post_events = [e for e in ev_list if e['timestamp'] > t_entry]
            t_timeout = t_entry + timeout_sec * 1000

            exit_p = p_entry
            hit_tp = False
            hit_sl = False
            hit_trailing = False
            is_rug = False
            exit_reason = f'TIMEOUT_{timeout_sec}S'

            sl_ticks = 0
            distinct_p = set()
            peak_roi = 0.0

            for e in post_events:
                t = e['timestamp']
                p = e['priceUsd']
                if p <= 0: continue
                distinct_p.add(p)
                cur_roi = (p - p_entry) / p_entry * 100.0
                peak_roi = max(peak_roi, cur_roi)

                # Check TP
                if cur_roi >= tp_pct:
                    exit_p = p
                    hit_tp = True
                    exit_reason = f'NET_TP_{tp_pct:.0f}%'
                    break

                # Check Trailing Profit
                if peak_roi >= trailing_trigger and cur_roi <= (peak_roi - trailing_giveback):
                    exit_p = p
                    hit_trailing = True
                    exit_reason = f'TRAILING_PROFIT_{peak_roi:.1f}%'
                    break

                # Check SL
                if cur_roi <= -sl_pct:
                    sl_ticks += 1
                    if sl_ticks >= 3 or len(distinct_p) >= 3:
                        exit_p = p
                        hit_sl = True
                        exit_reason = f'STOP_LOSS_{sl_pct:.0f}%'
                        if cur_roi <= -50.0:
                            is_rug = True
                        break

                if t >= t_timeout:
                    exit_p = p
                    break

            if not hit_tp and not hit_sl and not hit_trailing:
                timeout_evs = [e for e in post_events if e['timestamp'] <= t_timeout]
                if timeout_evs:
                    exit_p = timeout_evs[-1]['priceUsd']

            gross_roi = (exit_p - p_entry) / p_entry * 100.0
            net_roi = gross_roi - round_trip_fee_pct
            pnl = stake_usd * (net_roi / 100.0)
            is_win = net_roi > 0.0

            trades.append({
                'symbol': c['symbol'],
                'mint': m,
                'gen': c['gen'],
                'surge_at_entry': surge,
                'roi': net_roi,
                'pnl': pnl,
                'is_win': is_win,
                'is_rug': is_rug,
                'exit_reason': exit_reason
            })

        total = len(trades)
        wins = sum(1 for t in trades if t['is_win'])
        losses = total - wins
        rugs = sum(1 for t in trades if t['is_rug'])
        wr = (wins / total * 100) if total > 0 else 0
        total_pnl = sum(t['pnl'] for t in trades)
        gross_w = sum(t['pnl'] for t in trades if t['pnl'] > 0)
        gross_l = abs(sum(t['pnl'] for t in trades if t['pnl'] < 0))
        pf = (gross_w / gross_l) if gross_l > 0 else (999.0 if gross_w > 0 else 0)

        return {
            'total': total,
            'wins': wins,
            'losses': losses,
            'rugs': rugs,
            'wr': wr,
            'pnl': total_pnl,
            'pf': pf,
            'filtered': {
                'gen': filtered_gen,
                'toxic': filtered_toxic,
                'sells': filtered_sells,
                'stagnant': filtered_stagnant,
                'fomo': filtered_fomo
            },
            'trades': trades
        }

    # Test comparison
    baseline_comp = test_smartmoney_escalation_model(min_gen=1, grace_sec=0, min_surge_pct=-999, max_fomo_cap_pct=999, tp_pct=30, sl_pct=15, timeout_sec=35)
    
    print("\n" + "="*105)
    print("HASIL PERBANDINGAN BACKTEST: CURRENT BASELINE VS GOLDEN ESCALATION (0 RUGPULL)")
    print("="*105)
    print(f"{'Konfigurasi':<45} | {'Trades':<6} | {'W/L':<6} | {'WinRate':<8} | {'PnL ($)':<9} | {'PF':<6} | {'Rugs':<5}")
    print("-"*105)
    print(f"{'1. Baseline Lama (Detik 0, All-Gen, TO 35s)':<45} | {baseline_comp['total']:<6} | {baseline_comp['wins']}/{baseline_comp['losses']:<4} | {baseline_comp['wr']:>6.1f}%  | ${baseline_comp['pnl']:>7.2f} | {baseline_comp['pf']:>5.2f}x | {baseline_comp['rugs']:<5}")

    variations = [
        ("2. Escalation Gen>=2, Grace 15s, Surge 3-30%, TP 18%, TO 45s", 2, 15, 3.0, 30.0, 18, 10, 8.0, 4.0, 45),
        ("3. Escalation Gen>=2, Grace 15s, Surge 5-30%, TP 20%, TO 45s", 2, 15, 5.0, 30.0, 20, 10, 8.0, 4.0, 45),
        ("4. Escalation Gen>=2, Grace 15s, Surge 3-25%, TP 15%, TO 45s", 2, 15, 3.0, 25.0, 15, 10, 6.0, 3.0, 45),
        ("5. Escalation All-Gen, Grace 15s, Surge 5-30%, TP 18%, TO 45s", 1, 15, 5.0, 30.0, 18, 10, 8.0, 4.0, 45),
        ("6. Escalation Gen>=3, Grace 15s, Surge 5-30%, TP 20%, TO 60s", 3, 15, 5.0, 30.0, 20, 10, 8.0, 4.0, 60),
    ]

    for label, mg, gs, s_min, s_max, tp, sl, tr_trig, tr_give, to in variations:
        res = test_smartmoney_escalation_model(mg, gs, s_min, s_max, tp, sl, tr_trig, tr_give, to)
        print(f"{label:<45} | {res['total']:<6} | {res['wins']}/{res['losses']:<4} | {res['wr']:>6.1f}%  | ${res['pnl']:>7.2f} | {res['pf']:>5.2f}x | {res['rugs']:<5}")

if __name__ == '__main__':
    run_comprehensive_escalation_backtest()
