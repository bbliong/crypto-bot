import json
from datetime import datetime, timezone, timedelta

WIB = timezone(timedelta(hours=7))

with open('data/all_whale_pools_cache.json') as f:
    pools = json.load(f)

def run_sim(max_fomo):
    daily = {}
    stake = 5.0
    fee_rate = 0.005 # 1% roundtrip
    for p in pools:
        t0 = p['t0']
        p0 = p['p0']
        ticks = p['ticks']
        dur = p['duration']
        whale_sol = p['whale_sol']
        
        ticks_15s = [tk for tk in ticks if 0 <= (tk['t'] - t0) <= 15]
        if dur < 15 or len(ticks_15s) <= 1 or whale_sol < 10.0:
            continue
            
        p_15s = ticks_15s[-1]['pu']
        surge_15s = ((p_15s - p0) / p0) * 100.0
        if surge_15s < 5.0 or surge_15s > max_fomo:
            continue
            
        init_b = p.get('whale_initial_holding', 0)
        whale_sells = [tk for tk in ticks_15s if tk['e'] == 'sell' and tk.get('b', 0) > 0]
        min_b = min([tk['b'] for tk in whale_sells]) if whale_sells else init_b
        if init_b > 0 and (min_b / init_b) < 0.70:
            continue

        t_entry = ticks_15s[-1]['t']
        p_entry = p_15s
        post_ticks = [tk for tk in ticks if tk['t'] > t_entry and tk['pu'] > 0]

        hit_tp = False
        hit_sl = False
        consecutive_sl = 0
        exit_p = p_entry

        for tk in post_ticks:
            pu = tk['pu']
            g = ((pu - p_entry) / p_entry) * 100.0

            if g >= 30.0 and not hit_tp and not hit_sl:
                hit_tp = True
                exit_p = p_entry * 1.30
                break
            elif g <= -15.0:
                consecutive_sl += 1
                if consecutive_sl >= 3 and not hit_tp and not hit_sl:
                    hit_sl = True
                    exit_p = pu # Exit at the dump tick price
                    break
            else:
                consecutive_sl = 0

        if not hit_tp and not hit_sl:
            if post_ticks:
                exit_p = post_ticks[-1]['pu']
            else:
                exit_p = p_entry

        gross = stake * (exit_p / p_entry)
        net = gross * (1 - fee_rate) - (stake * fee_rate)
        pnl = net - stake

        dt = datetime.fromtimestamp(t0, WIB)
        day_str = dt.strftime('%Y-%m-%d')
        
        if day_str not in daily:
            daily[day_str] = {'trades': 0, 'wins': 0, 'losses': 0, 'timeouts': 0, 'pnl': 0.0}
        
        daily[day_str]['trades'] += 1
        daily[day_str]['pnl'] += pnl
        if hit_tp: daily[day_str]['wins'] += 1
        elif hit_sl: daily[day_str]['losses'] += 1
        else: daily[day_str]['timeouts'] += 1
        
    return daily

d_54 = run_sim(54)
d_65 = run_sim(65)

all_days = sorted(list(set(list(d_54.keys()) + list(d_65.keys()))))

print("=== RINCIAN PER HARI DENGAN PNL REAL ($5 MODAL) ===")
print(f"{'Tanggal':<12} | {'Sweet Spot (<=54%)':<35} || {'Agresif (<=65%)':<35}")
print(f"{'-'*12} | {'-'*35} || {'-'*35}")

for day in all_days:
    r54 = d_54.get(day, {'trades': 0, 'wins': 0, 'losses': 0, 'pnl': 0.0})
    r65 = d_65.get(day, {'trades': 0, 'wins': 0, 'losses': 0, 'pnl': 0.0})
    p54 = r54['pnl']
    p65 = r65['pnl']
    s54 = f"+${p54:.2f}" if p54 >= 0 else f"-${abs(p54):.2f}"
    s65 = f"+${p65:.2f}" if p65 >= 0 else f"-${abs(p65):.2f}"
    
    t54_str = f"{r54['trades']:2d} Trade: {r54['wins']:2d}W/{r54['losses']:2d}L ({s54})"
    t65_str = f"{r65['trades']:2d} Trade: {r65['wins']:2d}W/{r65['losses']:2d}L ({s65})"
    print(f"{day:<12} | {t54_str:<35} || {t65_str:<35}")

tot_p54 = sum(d['pnl'] for d in d_54.values())
tot_p65 = sum(d['pnl'] for d in d_65.values())
tot_w54 = sum(d['wins'] for d in d_54.values())
tot_w65 = sum(d['wins'] for d in d_65.values())
tot_l54 = sum(d['losses'] for d in d_54.values())
tot_l65 = sum(d['losses'] for d in d_65.values())

print(f"{'-'*12} | {'-'*35} || {'-'*35}")
print(f"{'TOTAL':<12} | {tot_w54}W / {tot_l54}L (Net: +${tot_p54:.2f}){'':<12} || {tot_w65}W / {tot_l65}L (Net: +${tot_p65:.2f})")
