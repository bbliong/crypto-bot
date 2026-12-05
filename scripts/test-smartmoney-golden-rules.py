#!/usr/bin/env python3
import json
from collections import defaultdict

def test_smartmoney_golden():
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

    # For each convergence event, let's track the price at T0, T+10s, T+15s, T+20s, T+30s, T+60s
    dataset = []
    for c in all_conv:
        m = c['mint']
        t0 = c['detectedAt']
        p0 = c.get('latestPriceUsd', c.get('avgPriceUsd', 0))
        if p0 <= 0: continue

        tags = set(tg.lower() for tr in c.get('trades', []) for tg in tr.get('tags', []))
        sub = events_by_mint.get(m, [])
        sub_after = [e for e in sub if e['timestamp'] >= t0]

        dataset.append({
            'mint': m,
            'symbol': c['symbol'],
            't0': t0,
            'p0': p0,
            'tags': tags,
            'total_buy_usd': c.get('totalBuyUsd', 0),
            'cadence_gap_ms': c.get('cadenceGapMs', 0),
            'sub_events': sub,
            'sub_after': sub_after
        })

    print(f"Valid dataset: {len(dataset)} tokens")

    # Let's test a strategy where:
    # 1. Wait GRACE_SEC (e.g. 15s)
    # 2. Check if there are any sells by smart money during grace -> REJECT
    # 3. Check if price at end of grace is > p0 (SURGE_PCT e.g. +3% to +35%)
    # 4. Check if smart money has continued buying (activity increased: buy count increased or inflow increased)
    # 5. TP +20%, SL -12%, Timeout 30s after entry

    def run_sim(grace_sec, min_surge, max_fomo, require_added_activity, tp, sl, timeout):
        trades = []
        stake = 5.0
        
        for d in dataset:
            t0 = d['t0']
            p0 = d['p0']
            t_entry = t0 + grace_sec * 1000
            
            # Events during grace
            grace_evs = [e for e in d['sub_events'] if t0 <= e['timestamp'] <= t_entry]
            
            # Condition: No smart money sell during grace
            grace_sells = [e for e in grace_evs if e['side'] == 'sell']
            if grace_sells:
                continue
                
            # Condition: Toxic tags
            if 'wash_trader' in d['tags'] or 'sandwich_bot' in d['tags'] or 'fomo' in d['tags']:
                continue
                
            # Get price at t_entry
            grace_prices = [e['priceUsd'] for e in grace_evs if e['priceUsd'] > 0]
            if grace_prices:
                p_entry = grace_prices[-1]
            else:
                # If no trade during grace, price is p0 (0% surge)
                p_entry = p0
                
            surge = (p_entry - p0) / p0 * 100.0
            if surge < min_surge or surge > max_fomo:
                continue
                
            if require_added_activity:
                grace_buys = [e for e in grace_evs if e['side'] == 'buy' and e['timestamp'] > t0]
                if not grace_buys:
                    continue
                    
            # ENTRY CONFIRMED!
            post_evs = [e for e in d['sub_events'] if e['timestamp'] > t_entry]
            t_timeout = t_entry + timeout * 1000
            
            exit_p = p_entry
            hit_tp = False
            hit_sl = False
            is_rug = False
            
            sl_ticks = 0
            distinct_p = set()
            
            for e in post_evs:
                t = e['timestamp']
                p = e['priceUsd']
                if p <= 0: continue
                distinct_p.add(p)
                roi = (p - p_entry) / p_entry * 100.0
                
                if roi >= tp:
                    exit_p = p
                    hit_tp = True
                    break
                if roi <= -sl:
                    sl_ticks += 1
                    if sl_ticks >= 3 or len(distinct_p) >= 3:
                        exit_p = p
                        hit_sl = True
                        if roi <= -50.0:
                            is_rug = True
                        break
                if t >= t_timeout:
                    exit_p = p
                    break
                    
            if not hit_tp and not hit_sl:
                timeout_evs = [e for e in post_evs if e['timestamp'] <= t_timeout]
                if timeout_evs:
                    exit_p = timeout_evs[-1]['priceUsd']
                    
            net_roi = ((exit_p - p_entry) / p_entry * 100.0) - 1.0 # 1% round trip fee
            pnl = stake * (net_roi / 100.0)
            is_win = net_roi > 0.0
            
            trades.append({
                'symbol': d['symbol'],
                'mint': d['mint'],
                'surge': surge,
                'roi': net_roi,
                'pnl': pnl,
                'is_win': is_win,
                'is_rug': is_rug,
                'exit_reason': f'TP_{tp}%' if hit_tp else f'SL_{sl}%' if hit_sl else f'TIMEOUT_{timeout}S'
            })
            
        tot = len(trades)
        wins = sum(1 for t in trades if t['is_win'])
        losses = tot - wins
        rugs = sum(1 for t in trades if t['is_rug'])
        wr = (wins / tot * 100) if tot > 0 else 0
        total_pnl = sum(t['pnl'] for t in trades)
        gross_w = sum(t['pnl'] for t in trades if t['pnl'] > 0)
        gross_l = abs(sum(t['pnl'] for t in trades if t['pnl'] < 0))
        pf = (gross_w / gross_l) if gross_l > 0 else (999.0 if gross_w > 0 else 0)
        return tot, wins, losses, rugs, wr, total_pnl, pf, trades

    suite = [
        # (name, grace_sec, min_surge, max_fomo, require_added_activity, tp, sl, timeout)
        ("A. Grace 10s + Surge >= 3% (No Activity Reqd, TP 20%, SL 12%, TO 25s)", 10, 3.0, 35.0, False, 20, 12, 25),
        ("B. Grace 15s + Surge >= 3% (No Activity Reqd, TP 20%, SL 12%, TO 25s)", 15, 3.0, 35.0, False, 20, 12, 25),
        ("C. Grace 15s + Surge >= 5% (TP 20%, SL 12%, TO 25s)", 15, 5.0, 35.0, False, 20, 12, 25),
        ("D. Grace 15s + Surge >= 5% + Added Buy Reqd (TP 20%, SL 12%, TO 25s)", 15, 5.0, 35.0, True, 20, 12, 25),
        ("E. Grace 15s + Surge >= 5% (TP 25%, SL 12%, TO 30s)", 15, 5.0, 35.0, False, 25, 12, 30),
        ("F. Grace 20s + Surge >= 5% (TP 20%, SL 12%, TO 30s)", 20, 5.0, 35.0, False, 20, 12, 30),
        ("G. Grace 20s + Surge >= 7% (TP 20%, SL 12%, TO 30s)", 20, 7.0, 35.0, False, 20, 12, 30),
        ("H. Grace 20s + Surge >= 7% + Added Buy Reqd (TP 20%, SL 12%, TO 30s)", 20, 7.0, 35.0, True, 20, 12, 30),
        ("I. Grace 15s + Surge >= 8% (TP 25%, SL 10%, TO 25s)", 15, 8.0, 35.0, False, 25, 10, 25),
        ("J. Grace 15s + Surge >= 10% (TP 20%, SL 10%, TO 25s)", 15, 10.0, 35.0, False, 20, 10, 25),
    ]

    print("\n" + "="*110)
    print("BACKTEST: GRACE PERIOD & SURGE CONFIRMATION FOR SMART MONEY")
    print("="*110)
    print(f"{'#':<2} | {'Strategy Model':<65} | {'Trades':<6} | {'W/L':<6} | {'WinRate':<8} | {'PnL ($)':<8} | {'PF':<6} | {'Rugs':<5}")
    print("-"*110)

    for idx, (name, g_sec, min_s, max_s, req_act, tp, sl, to) in enumerate(suite, 1):
        tot, w, l, rugs, wr, pnl, pf, trades = run_sim(g_sec, min_s, max_s, req_act, tp, sl, to)
        print(f"{idx:<2} | {name:<65} | {tot:<6} | {w}/{l:<4} | {wr:>6.1f}%  | ${pnl:>6.2f} | {pf:>5.2f}x | {rugs:<5}")

    # Inspect the best model trades
    tot, w, l, rugs, wr, pnl, pf, trades = run_sim(15, 8.0, 35.0, False, 25, 10, 25)
    print("\n" + "="*80)
    print(f"DETAIL TRADES MODEL I (Grace 15s, Surge >= 8%, TP 25%, SL 10%):")
    print("="*80)
    for i, t in enumerate(trades, 1):
        res = 'WIN 🟢' if t['is_win'] else 'LOSS 🔴'
        print(f"{i}. {t['symbol']:<10} ({t['mint'][:8]}...) | {res} | Surge: +{t['surge']:.1f}% | ROI: {t['roi']:>+6.2f}% | PnL: ${t['pnl']:>+5.2f} | Reason: {t['exit_reason']}")

if __name__ == '__main__':
    test_smartmoney_golden()
