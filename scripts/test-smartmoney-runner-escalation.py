#!/usr/bin/env python3
import json
from collections import defaultdict

def test_smartmoney_runner_escalation():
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

    print(f"Total convergence events: {len(all_conv)}")

    # Dedup convergence events per mint
    deduped = {}
    for c in all_conv:
        m = c['mint']
        if m not in deduped or c['detectedAt'] < deduped[m]['detectedAt']:
            deduped[m] = c

    print(f"Unique tokens with smart money confluence: {len(deduped)}")

    # Backtest simulation function
    def simulate_escalation_runner(obs_window_sec, min_total_wallets, min_total_inflow, min_surge_pct, max_surge_pct, tp_pct, sl_pct, timeout_sec):
        stake_usd = 5.0
        fee_pct = 1.0 # 1% round trip

        trades = []
        filtered_rugs = 0
        filtered_sells = 0
        filtered_stagnant = 0

        for m, c in deduped.items():
            t0 = c['detectedAt']
            p0 = c.get('latestPriceUsd', c.get('avgPriceUsd', 0))
            if p0 <= 0: continue

            ev_list = events_by_mint.get(m, [])
            t_obs_end = t0 + obs_window_sec * 1000

            # Events during observation window [t0, t_obs_end]
            obs_events = [e for e in ev_list if t0 <= e['timestamp'] <= t_obs_end]

            # 1. Zero-Rug Gate: Any sell by smart money during observation?
            obs_sells = [e for e in obs_events if e['side'] == 'sell']
            if obs_sells:
                filtered_sells += 1
                continue

            # 2. Check if price dropped significantly during observation (pre-entry crash/rug)
            obs_prices = [e['priceUsd'] for e in obs_events if e['priceUsd'] > 0]
            if obs_prices:
                min_obs_p = min(obs_prices)
                if (min_obs_p - p0) / p0 * 100 <= -15.0:
                    filtered_rugs += 1
                    continue
                p_entry = obs_prices[-1]
            else:
                p_entry = p0

            # 3. Check Price Surge confirmation
            surge = (p_entry - p0) / p0 * 100.0
            if surge < min_surge_pct or surge > max_surge_pct:
                filtered_stagnant += 1
                continue

            # 4. Check Smart Money Escalation (Meningkat!)
            # Count total unique smart wallets and total inflow up to t_obs_end
            cum_buys = [e for e in ev_list if e['side'] == 'buy' and e['timestamp'] <= t_obs_end]
            cum_wallets = set(e['maker'] for e in cum_buys)
            cum_inflow = sum(e['amountUsd'] for e in cum_buys)

            if len(cum_wallets) < min_total_wallets:
                filtered_stagnant += 1
                continue

            if cum_inflow < min_total_inflow:
                filtered_stagnant += 1
                continue

            # 5. Check toxic tags
            all_tags = set(tg.lower() for e in cum_buys for tg in e.get('tags', []))
            if 'wash_trader' in all_tags or 'sandwich_bot' in all_tags or 'fomo' in all_tags:
                filtered_stagnant += 1
                continue

            # === ENTRY TRIGGERED! ===
            # Enter at t_obs_end at price p_entry
            post_events = [e for e in ev_list if e['timestamp'] > t_obs_end]
            t_timeout = t_obs_end + timeout_sec * 1000

            exit_p = p_entry
            hit_tp = False
            hit_sl = False
            is_rug = False
            exit_reason = f'TIMEOUT_{timeout_sec}S'

            sl_ticks = 0
            distinct_p = set()

            for e in post_events:
                t = e['timestamp']
                p = e['priceUsd']
                if p <= 0: continue
                distinct_p.add(p)
                roi = (p - p_entry) / p_entry * 100.0

                if roi >= tp_pct:
                    exit_p = p
                    hit_tp = True
                    exit_reason = f'NET_TP_{tp_pct}%'
                    break

                if roi <= -sl_pct:
                    sl_ticks += 1
                    if sl_ticks >= 3 or len(distinct_p) >= 3:
                        exit_p = p
                        hit_sl = True
                        exit_reason = f'STOP_LOSS_{sl_pct}%'
                        if roi <= -40.0:
                            is_rug = True
                        break

                if t >= t_timeout:
                    exit_p = p
                    break

            if not hit_tp and not hit_sl:
                timeout_evs = [e for e in post_events if e['timestamp'] <= t_timeout]
                if timeout_evs:
                    exit_p = timeout_evs[-1]['priceUsd']

            gross_roi = (exit_p - p_entry) / p_entry * 100.0
            net_roi = gross_roi - fee_pct
            pnl = stake_usd * (net_roi / 100.0)
            is_win = net_roi > 0.0

            trades.append({
                'symbol': c['symbol'],
                'mint': m,
                'p0': p0,
                'p_entry': p_entry,
                'surge_at_entry': surge,
                'cum_wallets': len(cum_wallets),
                'cum_inflow': cum_inflow,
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
            'wr': wr,
            'pnl': total_pnl,
            'pf': pf,
            'rugs': rugs,
            'filtered_rugs': filtered_rugs,
            'trades': trades
        }

    # Grid search different observation windows, escalation thresholds, and TP/SL/Timeout
    grid = [
        # (name, obs_sec, min_wallets, min_inflow, min_surge, max_fomo, tp, sl, timeout)
        ("1. Pantau 30s + Wallets >= 3 + Inflow >= $200 + Surge 5-30% | TP 30%, SL 15%, TO 120s", 30, 3, 200, 5.0, 30.0, 30, 15, 120),
        ("2. Pantau 30s + Wallets >= 3 + Inflow >= $250 + Surge 5-35% | TP 30%, SL 15%, TO 180s", 30, 3, 250, 5.0, 35.0, 30, 15, 180),
        ("3. Pantau 45s + Wallets >= 3 + Inflow >= $200 + Surge 5-35% | TP 30%, SL 15%, TO 180s", 45, 3, 200, 5.0, 35.0, 30, 15, 180),
        ("4. Pantau 45s + Wallets >= 3 + Inflow >= $250 + Surge 5-40% | TP 30%, SL 15%, TO 180s", 45, 3, 250, 5.0, 40.0, 30, 15, 180),
        ("5. Pantau 45s + Wallets >= 4 + Inflow >= $300 + Surge 5-40% | TP 30%, SL 15%, TO 180s", 45, 4, 300, 5.0, 40.0, 30, 15, 180),
        ("6. Pantau 60s + Wallets >= 3 + Inflow >= $250 + Surge 5-40% | TP 30%, SL 15%, TO 180s", 60, 3, 250, 5.0, 40.0, 30, 15, 180),
        ("7. Pantau 60s + Wallets >= 4 + Inflow >= $350 + Surge 5-40% | TP 30%, SL 15%, TO 180s", 60, 4, 350, 5.0, 40.0, 30, 15, 180),
        ("8. Pantau 45s + Wallets >= 3 + Inflow >= $200 + Surge 5-35% | TP 25%, SL 12%, TO 120s", 45, 3, 200, 5.0, 35.0, 25, 12, 120),
        ("9. Pantau 45s + Wallets >= 3 + Inflow >= $250 + Surge 5-35% | TP 20%, SL 12%, TO 120s", 45, 3, 250, 5.0, 35.0, 20, 12, 120),
        ("10. Pantau 30s + Wallets >= 3 + Inflow >= $200 + Surge 5-30% | TP 20%, SL 12%, TO 90s", 30, 3, 200, 5.0, 30.0, 20, 12, 90),
    ]

    print("\n" + "="*115)
    print("BACKTEST: SMART MONEY RUNNER ESCALATION ('PANTAU DULU, JIKA MENINGKAT BARU MASUK')")
    print("="*115)
    print(f"{'#':<2} | {'Model Configuration':<65} | {'Trades':<6} | {'W/L':<6} | {'WinRate':<8} | {'PnL ($)':<8} | {'PF':<6} | {'Rugs':<5}")
    print("-"*115)

    for idx, (name, obs, w_cnt, inf, s_min, s_max, tp, sl, to) in enumerate(grid, 1):
        res = simulate_escalation_runner(obs, w_cnt, inf, s_min, s_max, tp, sl, to)
        print(f"{idx:<2} | {name:<65} | {res['total']:<6} | {res['wins']}/{res['losses']:<4} | {res['wr']:>6.1f}%  | ${res['pnl']:>6.2f} | {res['pf']:>5.2f}x | {res['rugs']:<5}")

    # Print detail trades from model 3 & 4
    for m_idx, (name, obs, w_cnt, inf, s_min, s_max, tp, sl, to) in [(3, grid[2]), (4, grid[3])]:
        res = simulate_escalation_runner(obs, w_cnt, inf, s_min, s_max, tp, sl, to)
        print("\n" + "="*80)
        print(f"DETAIL TRADES: Model #{m_idx} ({name})")
        print("="*80)
        for i, t in enumerate(res['trades'], 1):
            res_str = 'WIN 🟢' if t['is_win'] else 'LOSS 🔴'
            print(f"{i}. {t['symbol']:<10} ({t['mint'][:8]}...) | {res_str} | Surge: +{t['surge_at_entry']:.1f}% | Wallets: {t['cum_wallets']} | Inflow: ${t['cum_inflow']:.1f} | ROI: {t['roi']:>+6.2f}% | PnL: ${t['pnl']:>+5.2f} | Exit: {t['exit_reason']}")

if __name__ == '__main__':
    test_smartmoney_runner_escalation()
