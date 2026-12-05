#!/usr/bin/env python3
import json
from collections import defaultdict

def run_escalation_backtest():
    with open('data/smartmoney-native-events.jsonl') as f:
        native_events = [json.loads(line) for line in f]

    # Group by mint and sort by timestamp
    events_by_mint = defaultdict(list)
    for e in native_events:
        events_by_mint[e['mint']].append(e)

    for m in events_by_mint:
        events_by_mint[m].sort(key=lambda x: x['timestamp'])

    # Find initial smart money confluence triggers for every mint
    # Confluence trigger: sliding window 3m, >= 2 unique smart wallets buy, total buy >= $100
    triggers = []
    for m, ev_list in events_by_mint.items():
        recent_buys = []
        for i, e in enumerate(ev_list):
            if e['side'] != 'buy':
                continue
            cutoff = e['timestamp'] - 180000
            recent_buys = [b for b in recent_buys if b['timestamp'] >= cutoff]
            recent_buys.append(e)

            makers = set(b['maker'] for b in recent_buys)
            tot_usd = sum(b['amountUsd'] for b in recent_buys)
            if len(makers) >= 2 and tot_usd >= 100.0:
                # Found first confluence trigger for this mint
                triggers.append({
                    'mint': m,
                    'symbol': e.get('symbol', 'UNKNOWN'),
                    't0': e['timestamp'],
                    'p0': e['priceUsd'],
                    'initial_makers': makers,
                    'initial_inflow': tot_usd,
                    'initial_trades': list(recent_buys),
                    'all_events': ev_list
                })
                break # Only evaluate from first confluence

    print(f"Total tokens with initial Smart Money Confluence trigger: {len(triggers)}")

    # Test various Grace Windows and Escalation Rules
    # Grace Windows to test: 10s, 15s, 20s, 30s
    # Escalation metrics:
    # 1. New unique smart wallets added (e.g. >= 1 new wallet -> total >= 3)
    # 2. Inflow increased (e.g. +$50, +$100, +50%)
    # 3. 0 Sells during grace period
    # 4. Price confirmation (Price at T_wait > P0, e.g. +2% to +25%)
    # 5. Anti-toxic (no wash_trader, no sandwich_bot)

    def evaluate_model(grace_sec, min_added_wallets, min_inflow_increase_usd, min_surge_pct, max_fomo_cap_pct, tp_pct, sl_pct, timeout_sec):
        stake_usd = 5.0
        round_trip_fee_pct = 1.0 # 1% fee

        entered_trades = []
        aborted_rugs = 0
        aborted_stagnant = 0
        aborted_sells = 0

        for tr in triggers:
            m = tr['mint']
            t0 = tr['t0']
            p0 = tr['p0']
            if p0 <= 0: continue

            t_entry = t0 + grace_sec * 1000
            ev_list = tr['all_events']

            # Events during grace window [t0, t_entry]
            grace_events = [e for e in ev_list if t0 < e['timestamp'] <= t_entry]

            # 1. Check if any sell occurred during grace period -> ABORT!
            sells_in_grace = [e for e in grace_events if e['side'] == 'sell']
            if sells_in_grace:
                aborted_sells += 1
                continue

            # 2. Check price action during grace window
            # If price crashed during grace window (rugpull before entry) -> ABORT!
            grace_prices = [e['priceUsd'] for e in grace_events if e['priceUsd'] > 0]
            if grace_prices:
                min_grace_p = min(grace_prices)
                if (min_grace_p - p0) / p0 * 100 <= -15.0:
                    aborted_rugs += 1
                    continue
                p_entry = grace_prices[-1] # latest price at end of grace
            else:
                p_entry = p0

            # Price confirmation
            price_surge = (p_entry - p0) / p0 * 100.0
            if price_surge < min_surge_pct:
                aborted_stagnant += 1
                continue
            if price_surge > max_fomo_cap_pct:
                # Price pumped too hard, risk of buying the top
                aborted_stagnant += 1
                continue

            # 3. Check Smart Money Escalation during grace window
            grace_buys = [e for e in grace_events if e['side'] == 'buy']
            new_makers = set(e['maker'] for e in grace_buys if e['maker'] not in tr['initial_makers'])
            added_inflow = sum(e['amountUsd'] for e in grace_buys)

            if len(new_makers) < min_added_wallets:
                aborted_stagnant += 1
                continue

            if added_inflow < min_inflow_increase_usd:
                aborted_stagnant += 1
                continue

            # 4. Check toxic tags
            all_grace_tags = set(tg.lower() for e in grace_buys for tg in e.get('tags', []))
            initial_tags = set(tg.lower() for e in tr['initial_trades'] for tg in e.get('tags', []))
            combined_tags = all_grace_tags | initial_tags
            if 'wash_trader' in combined_tags or 'sandwich_bot' in combined_tags or 'fomo' in combined_tags:
                aborted_stagnant += 1
                continue

            # --- ENTRY CONFIRMED! ENTER AT p_entry at time t_entry ---
            post_entry_events = [e for e in ev_list if e['timestamp'] > t_entry]
            t_timeout = t_entry + timeout_sec * 1000

            exit_p = p_entry
            hit_tp = False
            hit_sl = False
            is_rugpull = False
            exit_reason = f'TIMEOUT_{timeout_sec}S'

            sl_ticks = 0
            distinct_p = set()

            for e in post_entry_events:
                t = e['timestamp']
                p = e['priceUsd']
                if p <= 0: continue
                distinct_p.add(p)

                cur_roi = (p - p_entry) / p_entry * 100.0

                # Check TP
                if cur_roi >= tp_pct:
                    exit_p = p
                    hit_tp = True
                    exit_reason = f'NET_TP_{tp_pct}%'
                    break

                # Check SL
                if cur_roi <= -sl_pct:
                    sl_ticks += 1
                    if sl_ticks >= 3 or len(distinct_p) >= 3:
                        exit_p = p
                        hit_sl = True
                        exit_reason = f'STOP_LOSS_{sl_pct}%'
                        if cur_roi <= -50.0:
                            is_rugpull = True
                        break

                # Check Timeout
                if t >= t_timeout:
                    exit_p = p
                    exit_reason = f'TIMEOUT_{timeout_sec}S'
                    break

            if not hit_tp and not hit_sl:
                sub_timeout = [e for e in post_entry_events if e['timestamp'] <= t_timeout]
                if sub_timeout:
                    exit_p = sub_timeout[-1]['priceUsd']
                else:
                    exit_p = p_entry

            gross_roi = (exit_p - p_entry) / p_entry * 100.0
            net_roi = gross_roi - round_trip_fee_pct
            pnl = stake_usd * (net_roi / 100.0)
            is_win = net_roi > 0.0

            entered_trades.append({
                'symbol': tr['symbol'],
                'mint': m,
                'p_entry': p_entry,
                'exit_p': exit_p,
                'roi': net_roi,
                'pnl': pnl,
                'is_win': is_win,
                'is_rugpull': is_rugpull,
                'reason': exit_reason,
                'surge_at_entry': price_surge,
                'added_wallets': len(new_makers),
                'added_inflow': added_inflow
            })

        total = len(entered_trades)
        wins = sum(1 for t in entered_trades if t['is_win'])
        losses = total - wins
        rugs = sum(1 for t in entered_trades if t['is_rugpull'])
        wr = (wins / total * 100) if total > 0 else 0
        total_pnl = sum(t['pnl'] for t in entered_trades)
        gross_w = sum(t['pnl'] for t in entered_trades if t['pnl'] > 0)
        gross_l = abs(sum(t['pnl'] for t in entered_trades if t['pnl'] < 0))
        pf = (gross_w / gross_l) if gross_l > 0 else (999.0 if gross_w > 0 else 0)

        return {
            'total': total,
            'wins': wins,
            'losses': losses,
            'wr': wr,
            'pnl': total_pnl,
            'pf': pf,
            'rugs': rugs,
            'aborted_rugs': aborted_rugs,
            'trades': entered_trades
        }

    # Grid search different escalation parameters
    test_suite = [
        # (name, grace_sec, min_added_wallets, min_inflow_usd, min_surge, max_fomo, tp, sl, timeout)
        ("1. Grace 15s + Wallets >= 1 Added + Inflow >= $50 + Surge 3-30%", 15, 1, 50, 3.0, 30.0, 25, 12, 45),
        ("2. Grace 15s + Wallets >= 1 Added + Inflow >= $100 + Surge 3-25%", 15, 1, 100, 3.0, 25.0, 25, 12, 45),
        ("3. Grace 20s + Wallets >= 1 Added + Inflow >= $50 + Surge 4-35%", 20, 1, 50, 4.0, 35.0, 25, 12, 45),
        ("4. Grace 20s + Wallets >= 1 Added + Inflow >= $100 + Surge 4-30%", 20, 1, 100, 4.0, 30.0, 25, 12, 45),
        ("5. Grace 20s + Wallets >= 2 Added + Inflow >= $150 + Surge 5-30%", 20, 2, 150, 5.0, 30.0, 25, 12, 45),
        ("6. Grace 25s + Wallets >= 1 Added + Inflow >= $80 + Surge 5-35%", 25, 1, 80, 5.0, 35.0, 25, 12, 45),
        ("7. Grace 30s + Wallets >= 1 Added + Inflow >= $100 + Surge 5-35%", 30, 1, 100, 5.0, 35.0, 25, 12, 60),
        ("8. Grace 20s + Inflow >= $100 + Surge 3-25% (TP=20%, SL=10%, TO=40s)", 20, 1, 100, 3.0, 25.0, 20, 10, 40),
        ("9. Grace 20s + Inflow >= $100 + Surge 3-25% (TP=30%, SL=12%, TO=45s)", 20, 1, 100, 3.0, 25.0, 30, 12, 45),
        ("10. Zero-Rug Ultra Strict (Grace 20s, Wallets>=1, Inflow>=$120, Surge 5-25%, TP=20%, SL=12%, TO=45s)", 20, 1, 120, 5.0, 25.0, 20, 12, 45),
    ]

    print("\n" + "="*115)
    print("BACKTEST: SMART MONEY ESCALATION MODEL ('TIDAK MASUK DI AWAL, PANTAU MENINGKAT BARU MASUK')")
    print("="*115)
    print(f"{'#':<2} | {'Model Configuration':<65} | {'Trades':<6} | {'W/L':<6} | {'WinRate':<8} | {'PnL ($)':<8} | {'PF':<6} | {'Rugs':<5}")
    print("-"*115)

    for idx, (name, g_sec, add_w, add_inf, min_s, max_s, tp, sl, to) in enumerate(test_suite, 1):
        res = evaluate_model(g_sec, add_w, add_inf, min_s, max_s, tp, sl, to)
        print(f"{idx:<2} | {name:<65} | {res['total']:<6} | {res['wins']}/{res['losses']:<4} | {res['wr']:>6.1f}%  | ${res['pnl']:>6.2f} | {res['pf']:>5.2f}x | {res['rugs']:<5}")

    # Inspect the best performing model trades in detail
    best_res = evaluate_model(20, 1, 100, 3.0, 25.0, 20, 10, 40)
    print("\n" + "="*80)
    print(f"DETAIL TRADES DARI BEST CONFIGURATION (Model #8):")
    print("="*80)
    for i, t in enumerate(best_res['trades'], 1):
        res_str = 'WIN 🟢' if t['is_win'] else 'LOSS 🔴'
        print(f"{i}. {t['symbol']:<10} ({t['mint'][:8]}...) | {res_str} | ROI: {t['roi']:>+6.2f}% | PnL: ${t['pnl']:>+5.2f} | Exit: {t['reason']} | Surge: +{t['surge_at_entry']:.1f}% | Added Wallets: +{t['added_wallets']} | Added $: ${t['added_inflow']:.1f}")

if __name__ == '__main__':
    run_escalation_backtest()
