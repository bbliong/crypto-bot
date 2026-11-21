#!/usr/bin/env python3
import json
from collections import defaultdict

def run_backtest():
    all_conv = []
    for fname in ['data/smartmoney-convergence-events.jsonl.bak_1795249851151', 'data/smartmoney-convergence-events.jsonl']:
        try:
            with open(fname) as f:
                for line in f:
                    if line.strip():
                        all_conv.append(json.loads(line))
        except FileNotFoundError:
            pass

    with open('data/smartmoney-native-events.jsonl') as f:
        native_events = [json.loads(line) for line in f]

    events_by_mint = defaultdict(list)
    for e in native_events:
        events_by_mint[e['mint']].append(e)

    # Dedup convergence events by mint if multiple within 10 minutes
    deduped_conv = []
    seen_mints = {}
    for c in all_conv:
        m = c['mint']
        t = c['detectedAt']
        if m in seen_mints and (t - seen_mints[m]) < 600 * 1000:
            continue
        seen_mints[m] = t
        deduped_conv.append(c)

    print(f"Total raw convergence signals: {len(all_conv)}, deduped: {len(deduped_conv)}")

    # Pre-extract features and chronological price ticks for each signal
    dataset = []
    for c in deduped_conv:
        m = c['mint']
        t_detect = c['detectedAt']
        entry_p = c.get('latestPriceUsd', c.get('avgPriceUsd', 0))
        if entry_p <= 0:
            continue

        # Extract all maker tags
        all_tags = set()
        for tr in c.get('trades', []):
            for tg in tr.get('tags', []):
                all_tags.add(tg.lower())

        total_buy_usd = c.get('totalBuyUsd', 0)
        unique_makers = c.get('uniqueMakersCount', len(c.get('makers', [])))
        cadence_gap_ms = c.get('cadenceGapMs', 0)

        # Subsequent trades
        sub = [e for e in events_by_mint[m] if e['timestamp'] >= t_detect]
        sub.sort(key=lambda x: x['timestamp'])

        # Prior sells (sells within 3m before detection)
        prior_sells = [e for e in events_by_mint[m] if e['side'] == 'sell' and (t_detect - 180000) <= e['timestamp'] <= t_detect]

        dataset.append({
            'mint': m,
            'symbol': c.get('symbol', 'UNKNOWN'),
            't_detect': t_detect,
            'entry_p': entry_p,
            'tags': all_tags,
            'total_buy_usd': total_buy_usd,
            'unique_makers': unique_makers,
            'cadence_gap_ms': cadence_gap_ms,
            'prior_sells_count': len(prior_sells),
            'sub_events': sub
        })

    print(f"Processed dataset size: {len(dataset)} valid tokens")

    # Simulation engine for a specific filter configuration and TP/SL/Timeout
    def simulate_strategy(data, filter_fn, tp_pct, sl_pct, timeout_sec):
        stake_usd = 5.0
        fee_pct = 0.5 # 0.5% each way = 1.0% round-trip
        
        trades = []
        for d in data:
            if not filter_fn(d):
                continue

            entry_p = d['entry_p']
            t_detect = d['t_detect']
            t_timeout = t_detect + timeout_sec * 1000

            sub = d['sub_events']
            exit_p = entry_p
            exit_reason = f'TIMEOUT_{timeout_sec}S'
            is_win = False
            hit_tp = False
            hit_sl = False

            if not sub:
                # No subsequent ticks -> flat exit at timeout minus fees
                gross_roi = 0.0
                net_roi = gross_roi - 1.0
                realized_pnl = stake_usd * (net_roi / 100.0)
                trades.append({
                    'symbol': d['symbol'],
                    'roi': net_roi,
                    'pnl': realized_pnl,
                    'is_win': False,
                    'reason': 'NO_TICKS_TIMEOUT'
                })
                continue

            # Check tick by tick
            sl_tick_count = 0
            distinct_prices = set()

            for e in sub:
                t = e['timestamp']
                p = e['priceUsd']
                if p <= 0: continue
                distinct_prices.add(p)

                cur_roi = (p - entry_p) / entry_p * 100.0

                # Check TP
                if cur_roi >= tp_pct:
                    exit_p = p
                    exit_reason = f'NET_TP_{tp_pct}%'
                    hit_tp = True
                    break

                # Check SL (requires 3 distinct ticks)
                if cur_roi <= -sl_pct:
                    sl_tick_count += 1
                    if len(distinct_prices) >= 3 or sl_tick_count >= 3:
                        exit_p = p
                        exit_reason = f'SL_{sl_pct}%'
                        hit_sl = True
                        break

                # Check Timeout
                if t >= t_timeout:
                    exit_p = p
                    exit_reason = f'TIMEOUT_{timeout_sec}S'
                    break

            if not hit_tp and not hit_sl:
                # Use last available price at or before timeout
                timeout_sub = [e for e in sub if e['timestamp'] <= t_timeout]
                if timeout_sub:
                    exit_p = timeout_sub[-1]['priceUsd']
                elif sub:
                    exit_p = sub[0]['priceUsd']

            gross_roi = (exit_p - entry_p) / entry_p * 100.0
            net_roi = gross_roi - 1.0 # deduct 1% round trip fee
            realized_pnl = stake_usd * (net_roi / 100.0)
            is_win = net_roi > 0.0

            trades.append({
                'symbol': d['symbol'],
                'roi': net_roi,
                'pnl': realized_pnl,
                'is_win': is_win,
                'reason': exit_reason
            })

        if not trades:
            return {'total': 0, 'wins': 0, 'losses': 0, 'wr': 0, 'pnl': 0, 'profit_factor': 0}

        wins = sum(1 for t in trades if t['is_win'])
        losses = len(trades) - wins
        wr = (wins / len(trades) * 100) if trades else 0
        total_pnl = sum(t['pnl'] for t in trades)
        gross_win = sum(t['pnl'] for t in trades if t['pnl'] > 0)
        gross_loss = abs(sum(t['pnl'] for t in trades if t['pnl'] < 0))
        pf = (gross_win / gross_loss) if gross_loss > 0 else (999.0 if gross_win > 0 else 0)

        return {
            'total': len(trades),
            'wins': wins,
            'losses': losses,
            'wr': wr,
            'pnl': total_pnl,
            'profit_factor': pf,
            'avg_roi': sum(t['roi'] for t in trades) / len(trades)
        }

    # Define various filter models to test
    filter_models = {
        '0_Unfiltered_Raw': lambda d: True,
        '1_Anti_Wash': lambda d: 'wash_trader' not in d['tags'],
        '2_Anti_Wash_And_Sandwich': lambda d: 'wash_trader' not in d['tags'] and 'sandwich_bot' not in d['tags'],
        '3_Anti_Wash_Sandwich_0PriorSell': lambda d: 'wash_trader' not in d['tags'] and 'sandwich_bot' not in d['tags'] and d['prior_sells_count'] == 0,
        '4_Current_Baseline (Cadence<=2.5s, AntiWash)': lambda d: 'wash_trader' not in d['tags'] and d['prior_sells_count'] == 0 and d['cadence_gap_ms'] <= 2500,
        '5_Pure_Alpha (AntiWash, AntiSandwich, Cadence<=1.5s, 0Sell)': lambda d: 'wash_trader' not in d['tags'] and 'sandwich_bot' not in d['tags'] and d['prior_sells_count'] == 0 and d['cadence_gap_ms'] <= 1500,
        '6_High_Conviction (AntiWash+Sandwich, Min$150, Cadence<=2s)': lambda d: 'wash_trader' not in d['tags'] and 'sandwich_bot' not in d['tags'] and d['prior_sells_count'] == 0 and d['cadence_gap_ms'] <= 2000 and d['total_buy_usd'] >= 150.0,
        '7_Whale_Syndicate (AntiWash+Sandwich, Min$250, Cadence<=2.5s)': lambda d: 'wash_trader' not in d['tags'] and 'sandwich_bot' not in d['tags'] and d['prior_sells_count'] == 0 and d['cadence_gap_ms'] <= 2500 and d['total_buy_usd'] >= 250.0,
        '8_Elite_Degen (Tags Include axiom/padre/kol, AntiWash+Sandwich)': lambda d: 'wash_trader' not in d['tags'] and 'sandwich_bot' not in d['tags'] and d['prior_sells_count'] == 0 and any(t in d['tags'] for t in ['axiom', 'padre', 'kol', 'bluechip_owner']),
        '9_Triple_Consensus (Makers>=3, AntiWash+Sandwich)': lambda d: 'wash_trader' not in d['tags'] and 'sandwich_bot' not in d['tags'] and d['prior_sells_count'] == 0 and d['unique_makers'] >= 3,
    }

    # Grid search TP, SL, Timeout on each filter model
    results = []
    
    tp_options = [15, 20, 25, 30]
    sl_options = [12, 15]
    timeout_options = [20, 30, 35, 45, 60]

    print("\n" + "="*80)
    print("RUNNING MULTI-FACTOR GRID SEARCH FOR BEST SMART MONEY PATTERN...")
    print("="*80)

    for model_name, fn in filter_models.items():
        for tp in tp_options:
            for sl in sl_options:
                for to in timeout_options:
                    res = simulate_strategy(dataset, fn, tp, sl, to)
                    if res['total'] >= 5: # only statistically significant
                        results.append({
                            'model': model_name,
                            'tp': tp,
                            'sl': sl,
                            'timeout': to,
                            **res
                        })

    # Sort results by Profit Factor, then PnL, then Win Rate
    sorted_by_pnl = sorted(results, key=lambda x: (x['pnl'], x['profit_factor']), reverse=True)

    print("\n" + "="*105)
    print(f"TOP 12 BEST SMART MONEY PATTERNS RANKED BY NET PNL & PROFIT FACTOR")
    print("="*105)
    print(f"{'#':<2} | {'Model Name':<38} | {'TP%':<4} | {'SL%':<4} | {'TO(s)':<5} | {'Trades':<6} | {'Win Rate':<8} | {'PnL ($)':<9} | {'Profit Factor':<13} | {'Avg ROI':<8}")
    print("-"*105)

    for idx, r in enumerate(sorted_by_pnl[:12], 1):
        print(f"{idx:<2} | {r['model']:<38} | {r['tp']:<4} | {r['sl']:<4} | {r['timeout']:<5} | {r['total']:<6} | {r['wr']:>6.1f}%  | ${r['pnl']:>7.2f} | {r['profit_factor']:>12.2f}x | {r['avg_roi']:>6.2f}%")

    print("\n" + "="*105)
    print("COMPARISON: FILTER IMPACT AT IDENTICAL TP=25%, SL=15%, TO=35s")
    print("="*105)
    print(f"{'Model Name':<42} | {'Trades':<6} | {'Wins':<5} | {'Losses':<6} | {'Win Rate':<8} | {'PnL ($)':<9} | {'Profit Factor':<13}")
    print("-"*105)

    for model_name, fn in filter_models.items():
        res = simulate_strategy(dataset, fn, 25, 15, 35)
        print(f"{model_name:<42} | {res['total']:<6} | {res['wins']:<5} | {res['losses']:<6} | {res['wr']:>6.1f}%  | ${res['pnl']:>7.2f} | {res['profit_factor']:>12.2f}x")

if __name__ == '__main__':
    run_backtest()
