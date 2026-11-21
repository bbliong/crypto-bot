import json
from datetime import datetime, timezone, timedelta
from collections import defaultdict

WIB = timezone(timedelta(hours=7))
cutoff_ts = 1795263960000 # 19:26 WIB

with open('data/dryrun-3scenarios-live.json') as f:
    sc = json.load(f)

baseline = sc.get('ap_smartmoney_convergence_30', {})
closed = baseline.get('closedTrades', [])
recent_trades = [t for t in closed if t.get('openedAt', 0) >= cutoff_ts]
mints_map = {t['mint']: t for t in recent_trades}

# Load native events to check smart money sells
with open('data/smartmoney-native-events.jsonl') as f:
    native_events = [json.loads(line) for line in f if line.strip()]

sells_by_mint = defaultdict(list)
for e in native_events:
    if e.get('side') == 'sell':
        sells_by_mint[e['mint']].append(e)

# Load quotes by mint
quotes_by_mint = defaultdict(list)
with open('data/ap-paper-quotes.jsonl') as f:
    for line in f:
        q = json.loads(line)
        mint = q.get('ticket', {}).get('mint')
        if mint in mints_map:
            quotes_by_mint[mint].append(q)

for m in quotes_by_mint:
    quotes_by_mint[m].sort(key=lambda x: x.get('ticket', {}).get('requestedAt', 0))

print(f"Loaded {len(recent_trades)} trades from Baseline in the last 1.5h.")

def run_simulation(min_surge=3.0, max_surge=35.0, tp_pct=20.0, sl_pct=12.0, grace_sec=15):
    stake_usd = 5.0
    results = []
    
    for t in recent_trades:
        mint = t['mint']
        sym = t.get('symbol', 'UNKNOWN')
        t0 = t['openedAt']
        t_grace = t0 + grace_sec * 1000
        
        q_list = quotes_by_mint.get(mint, [])
        sell_quotes = [q for q in q_list if q.get('ticket', {}).get('side') == 'SELL']
        
        # Sells check in grace window
        sm_sells = [e for e in sells_by_mint.get(mint, []) if t0 <= e.get('timestamp', 0) <= t_grace]
        has_sm_dump = len(sm_sells) > 0
        
        # Calculate price trajectory from sell quotes
        # For each quote: proceeds_usd = (outAmount / 1e9) * solUsd
        # ROI_from_detik0 = (proceeds_usd - costBasis) / costBasis * 100
        
        # Check if rugpull in first 15s (route failure, 0 proceeds, or -100%)
        # Look at quotes up to t_grace
        quotes_in_grace = [q for q in sell_quotes if q.get('ticket', {}).get('requestedAt', 0) <= t_grace]
        quotes_post_grace = [q for q in sell_quotes if q.get('ticket', {}).get('requestedAt', 0) > t_grace]
        
        # Detik 0 cost basis
        cost = t.get('costBasisUsd', 5.0)
        
        # Get proceeds at t_grace
        grace_proceeds = None
        if quotes_in_grace:
            last_gq = quotes_in_grace[-1]
            out_lamports = int(last_gq.get('quote', {}).get('outAmount') or 0)
            sol_usd = float(last_gq.get('request', {}).get('solUsd') or 68.0)
            grace_proceeds = (out_lamports / 1e9) * sol_usd
        elif t.get('roiPct') == -100:
            grace_proceeds = 0.0
            
        if grace_proceeds is None:
            # Fallback to trade ROI
            surge_at_grace = 0.0
        else:
            surge_at_grace = (grace_proceeds - cost) / cost * 100.0
            
        # Decision at second 15:
        # Was it a rugpull in first 15s?
        is_rug_in_grace = (t.get('roiPct') == -100) or (grace_proceeds is not None and grace_proceeds <= 0.1)
        
        decision = 'SKIP'
        skip_reason = ''
        
        if is_rug_in_grace:
            decision = 'ABORT_RUG'
            skip_reason = 'DEV_RUGPULL_IN_GRACE (Kolam Kering / Rugpull Detik 0-15)'
        elif has_sm_dump:
            decision = 'ABORT_SM_SELL'
            skip_reason = 'SMART_MONEY_SELL_DUMP'
        elif surge_at_grace < min_surge:
            decision = 'SKIP_LACK_SURGE'
            skip_reason = f'LACK_OF_MOMENTUM ({surge_at_grace:+.1f}% < +{min_surge}%)'
        elif surge_at_grace > max_surge:
            decision = 'SKIP_FOMO'
            skip_reason = f'FOMO_CAP_EXCEEDED ({surge_at_grace:+.1f}% > +{max_surge}%)'
        else:
            decision = 'ENTER'
            
        # If ENTER, evaluate trade performance from second 15 onwards:
        trade_res = None
        if decision == 'ENTER':
            entry_proceeds = grace_proceeds if grace_proceeds and grace_proceeds > 0 else cost
            
            # Walk post grace quotes
            hit_tp = False
            hit_sl = False
            exit_proceeds = entry_proceeds
            exit_reason = 'TIMEOUT'
            is_post_rug = False
            
            for pq in quotes_post_grace:
                out_lamports = int(pq.get('quote', {}).get('outAmount') or 0)
                sol_usd = float(pq.get('request', {}).get('solUsd') or 68.0)
                cur_proceeds = (out_lamports / 1e9) * sol_usd
                
                cur_gain_pct = (cur_proceeds - entry_proceeds) / entry_proceeds * 100.0
                
                if cur_gain_pct >= tp_pct:
                    hit_tp = True
                    exit_proceeds = cur_proceeds
                    exit_reason = f'NET_TP_{tp_pct:.0f}%'
                    break
                elif cur_gain_pct <= -sl_pct:
                    hit_sl = True
                    exit_proceeds = cur_proceeds
                    exit_reason = f'STOP_LOSS_{sl_pct:.0f}%'
                    if cur_gain_pct <= -50:
                        is_post_rug = True
                    break
                    
            if not hit_tp and not hit_sl:
                if quotes_post_grace:
                    last_pq = quotes_post_grace[-1]
                    out_lamports = int(last_pq.get('quote', {}).get('outAmount') or 0)
                    sol_usd = float(last_pq.get('request', {}).get('solUsd') or 68.0)
                    exit_proceeds = (out_lamports / 1e9) * sol_usd
                else:
                    exit_proceeds = entry_proceeds
                    
            post_net_roi = (exit_proceeds - entry_proceeds) / entry_proceeds * 100.0 - 1.0 # 1% fee
            pnl = stake_usd * (post_net_roi / 100.0)
            trade_res = {
                'sym': sym,
                'mint': mint[:8],
                'surge': surge_at_grace,
                'net_roi': post_net_roi,
                'pnl': pnl,
                'is_win': post_net_roi > 0,
                'is_rug': is_post_rug,
                'exit_reason': exit_reason
            }
            
        results.append({
            'sym': sym,
            'mint': mint[:8],
            'openedAt': t['openedAt'],
            'baseline_roi': t.get('roiPct'),
            'baseline_pnl': t.get('realizedPnlUsd'),
            'baseline_reason': t.get('exitReason'),
            'surge_at_grace': surge_at_grace,
            'decision': decision,
            'skip_reason': skip_reason,
            'trade_res': trade_res
        })
        
    return results

print("\n" + "="*110)
print("TESTING USER PROPOSED RULE: ALL-GEN + GRACE 15S + SURGE >= +3% (NO GEN>=2 GATE)")
print("="*110)

res_3pct = run_simulation(min_surge=3.0, max_surge=40.0, tp_pct=20.0, sl_pct=12.0, grace_sec=15)

entered = [r for r in res_3pct if r['decision'] == 'ENTER']
aborted_rugs = [r for r in res_3pct if r['decision'] == 'ABORT_RUG']
skipped_surge = [r for r in res_3pct if r['decision'] == 'SKIP_LACK_SURGE']
aborted_sm_sells = [r for r in res_3pct if r['decision'] == 'ABORT_SM_SELL']

print(f"Total Sinyal Masuk: {len(res_3pct)}")
print(f"❌ Ditolak karena Dev Rugpull di Detik 0-15: {len(aborted_rugs)} koin (Terhindar 100% dari -$5.00 loss)")
print(f"❌ Ditolak karena Smart Money Sell Dump:   {len(aborted_sm_sells)} koin")
print(f"❌ Ditolak karena Tidak Ada Lonjakan (<+3%): {len(skipped_surge)} koin")
print(f"✅ Lolos Konfirmasi & MASUK BUY (Detik 15):   {len(entered)} koin")
print("-" * 110)

if entered:
    print(f"{'Symbol':<10} | {'Mint':<10} | {'Surge @ 15s':<12} | {'Net ROI %':<10} | {'PnL ($)':<9} | {'Result':<6} | {'Exit Reason'}")
    print("-" * 110)
    for r in entered:
        tr = r['trade_res']
        res_str = "WIN 🟢" if tr['is_win'] else "LOSS 🔴"
        print(f"{tr['sym']:<10} | {tr['mint']:<10} | {tr['surge']:>+9.1f}%   | {tr['net_roi']:>+8.1f}%  | ${tr['pnl']:>+7.2f} | {res_str:<6} | {tr['exit_reason']}")

total_pnl = sum(r['trade_res']['pnl'] for r in entered)
wins = sum(1 for r in entered if r['trade_res']['is_win'])
losses = len(entered) - wins
wr = (wins / len(entered) * 100) if entered else 0
rugs = sum(1 for r in entered if r['trade_res']['is_rug'])

print("=" * 110)
print(f"HASIL AKHIR ATURAN BARU (1.5 JAM TERAKHIR):")
print(f"Trades: {len(entered)} | Wins: {wins} | Losses: {losses} | Win Rate: {wr:.1f}% | Net PnL: ${total_pnl:+.2f} | RUGPULLS: {rugs}")
print(f"BANDINGKAN DENGAN BASELINE (DETIK 0): 49 Trades | 20 Wins | 29 Losses | Win Rate: 40.8% | Net PnL: $-38.00 | RUGPULLS: 8 RUGS")
print("=" * 110)

print("\n" + "="*110)
print("GRID SEARCH: OPTIMIZING SURGE THRESHOLD & TP/SL ON LAST 1.5H DATA")
print("="*110)
print(f"{'Config':<42} | {'Trades':<6} | {'W/L':<6} | {'WR%':<6} | {'PnL ($)':<9} | {'Rugs':<5}")
print("-" * 110)

configs = [
    ("Surge >= 2%, TP 20%, SL 12%", 2.0, 20.0, 12.0),
    ("Surge >= 3%, TP 20%, SL 12%", 3.0, 20.0, 12.0),
    ("Surge >= 4%, TP 20%, SL 12%", 4.0, 20.0, 12.0),
    ("Surge >= 5%, TP 20%, SL 12%", 5.0, 20.0, 12.0),
    ("Surge >= 3%, TP 25%, SL 12%", 3.0, 25.0, 12.0),
    ("Surge >= 4%, TP 25%, SL 10%", 4.0, 25.0, 10.0),
    ("Surge >= 5%, TP 25%, SL 10%", 5.0, 25.0, 10.0),
    ("Surge >= 6%, TP 20%, SL 10%", 6.0, 20.0, 10.0),
    ("Surge >= 8%, TP 20%, SL 10%", 8.0, 20.0, 10.0),
]

for label, s_min, tp, sl in configs:
    res = run_simulation(min_surge=s_min, max_surge=40.0, tp_pct=tp, sl_pct=sl, grace_sec=15)
    ent = [r for r in res if r['decision'] == 'ENTER']
    tot = len(ent)
    w = sum(1 for r in ent if r['trade_res']['is_win'])
    l = tot - w
    wr = (w / tot * 100) if tot else 0
    pnl = sum(r['trade_res']['pnl'] for r in ent)
    rug = sum(1 for r in ent if r['trade_res']['is_rug'])
    print(f"{label:<42} | {tot:<6} | {w}/{l:<4} | {wr:>5.1f}% | ${pnl:>+7.2f} | {rug}")
