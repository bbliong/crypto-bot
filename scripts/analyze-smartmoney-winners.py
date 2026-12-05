import json
from collections import defaultdict

# 1. Load raw events
raw_events_by_mint = defaultdict(list)
with open('data/smartmoney-native-events.jsonl') as f:
    for line in f:
        line = line.strip()
        if not line: continue
        try:
            ev = json.loads(line)
            m = ev.get('mint')
            if m:
                raw_events_by_mint[m].append(ev)
        except Exception:
            pass

# 2. Load convergence events
convergences_by_mint = defaultdict(list)
with open('data/smartmoney-convergence-events.jsonl') as f:
    for line in f:
        line = line.strip()
        if not line: continue
        try:
            ev = json.loads(line)
            m = ev.get('mint')
            if m:
                convergences_by_mint[m].append(ev)
        except Exception:
            pass

# 3. Load dryrun trades
with open('data/dryrun-3scenarios-live.json') as f:
    live = json.load(f)

baseline = live.get('ap_smartmoney_convergence_30', {})
closed = baseline.get('closedTrades', [])
guarded = live.get('ap_smartmoney_convergence_30_g', {})
guarded_closed = guarded.get('closedTrades', [])

win_trades = [t for t in closed if t.get('isWin') or t.get('realizedPnlUsd', 0) > 0]
loss_trades = [t for t in closed if not t.get('isWin') and t.get('realizedPnlUsd', 0) <= 0]

print('========================================================================================')
print('                         ANALISIS SMART MONEY: WINNERS vs LOSERS                        ')
print('========================================================================================\n')

print(f'Total Baseline Closed Trades : {len(closed)}')
print(f'Wins: {len(win_trades)} | Losses: {len(loss_trades)} | Win Rate: {len(win_trades)/len(closed)*100:.1f}%\n')

print('--- DETAIL 18 TOKEN WINNER (BASELINE) ---')
win_wallets_at_entry = []
win_usd_at_entry = []
win_wallets_lifetime = []
win_usd_lifetime = []

for t in win_trades:
    mint = t.get('mint')
    sym = t.get('symbol')
    pnl = t.get('realizedPnlUsd', 0)
    roi = t.get('roiPct', 0)
    conv_list = convergences_by_mint.get(mint, [])
    conv = conv_list[0] if conv_list else {}
    
    makers_entry = conv.get('uniqueMakersCount', 0)
    usd_entry = conv.get('totalBuyUsd', 0)
    
    # lifetime raw buys
    raw_buys = [e for e in raw_events_by_mint.get(mint, []) if e.get('side') == 'buy']
    makers_life = len(set(e.get('maker') for e in raw_buys if e.get('maker')))
    usd_life = sum(e.get('amountUsd', 0) for e in raw_buys)
    
    win_wallets_at_entry.append(makers_entry)
    win_usd_at_entry.append(usd_entry)
    win_wallets_lifetime.append(makers_life)
    win_usd_lifetime.append(usd_life)
    
    reason = t.get('exitReason')
    print(f"WIN {sym:<10} | PnL: +${pnl:5.2f} ({roi:+5.1f}%) | Entry SM: {makers_entry} dompet (${usd_entry:6.1f}) | Lifetime SM: {makers_life} dompet (${usd_life:7.1f}) | Exit: {reason}")

print('\n--- DETAIL TOKEN WINNER (GUARDED V2) ---')
for t in guarded_closed:
    mint = t.get('mint')
    sym = t.get('symbol')
    pnl = t.get('realizedPnlUsd', 0)
    roi = t.get('roiPct', 0)
    conv_list = convergences_by_mint.get(mint, [])
    conv = conv_list[0] if conv_list else {}
    makers_entry = conv.get('uniqueMakersCount', 0)
    usd_entry = conv.get('totalBuyUsd', 0)
    raw_buys = [e for e in raw_events_by_mint.get(mint, []) if e.get('side') == 'buy']
    makers_life = len(set(e.get('maker') for e in raw_buys if e.get('maker')))
    usd_life = sum(e.get('amountUsd', 0) for e in raw_buys)
    reason = t.get('exitReason')
    print(f"WIN {sym:<10} | PnL: +${pnl:5.2f} ({roi:+5.1f}%) | Entry SM: {makers_entry} dompet (${usd_entry:6.1f}) | Lifetime SM: {makers_life} dompet (${usd_life:7.1f}) | Exit: {reason}")

loss_wallets_at_entry = []
loss_usd_at_entry = []
loss_wallets_lifetime = []
loss_usd_lifetime = []

for t in loss_trades:
    mint = t.get('mint')
    conv_list = convergences_by_mint.get(mint, [])
    conv = conv_list[0] if conv_list else {}
    makers_entry = conv.get('uniqueMakersCount', 0)
    usd_entry = conv.get('totalBuyUsd', 0)
    raw_buys = [e for e in raw_events_by_mint.get(mint, []) if e.get('side') == 'buy']
    makers_life = len(set(e.get('maker') for e in raw_buys if e.get('maker')))
    usd_life = sum(e.get('amountUsd', 0) for e in raw_buys)
    
    loss_wallets_at_entry.append(makers_entry)
    loss_usd_at_entry.append(usd_entry)
    loss_wallets_lifetime.append(makers_life)
    loss_usd_lifetime.append(usd_life)

avg = lambda l: sum(l)/len(l) if l else 0

print('\n========================================================================================')
print('                         PERBANDINGAN RATA-RATA: WIN vs LOSS                            ')
print('========================================================================================')
print(f'METRIK                                 | KELOMPOK WIN (n={len(win_trades)}) | KELOMPOK LOSS (n={len(loss_trades)})')
print('---------------------------------------+---------------------+----------------------')
print(f'Rata-rata Dompet Smart Money (Entry)   | {avg(win_wallets_at_entry):.2f} dompet           | {avg(loss_wallets_at_entry):.2f} dompet')
print(f'Rata-rata Akumulasi USD (Entry)        | ${avg(win_usd_at_entry):.2f}             | ${avg(loss_usd_at_entry):.2f}')
print(f'Rata-rata Dompet Smart Money (Lifetime)| {avg(win_wallets_lifetime):.2f} dompet           | {avg(loss_wallets_lifetime):.2f} dompet')
print(f'Rata-rata Total Inflow USD (Lifetime)  | ${avg(win_usd_lifetime):.2f}             | ${avg(loss_usd_lifetime):.2f}')

print('\n========================================================================================')
print('        SIMULASI FILTER: BAGAIMANA JIKA MINIMAL DOMPET SMART MONEY DINAIKKAN?          ')
print('========================================================================================')

# Check threshold analysis
for min_wallets in [2, 3, 4, 5, 6]:
    filtered_trades = []
    for t in closed:
        mint = t.get('mint')
        conv_list = convergences_by_mint.get(mint, [])
        conv = conv_list[0] if conv_list else {}
        makers_entry = conv.get('uniqueMakersCount', 0)
        if makers_entry >= min_wallets:
            filtered_trades.append(t)
    
    w = [t for t in filtered_trades if t.get('isWin') or t.get('realizedPnlUsd', 0) > 0]
    l = [t for t in filtered_trades if not t.get('isWin') and t.get('realizedPnlUsd', 0) <= 0]
    total = len(filtered_trades)
    wr = len(w)/total*100 if total > 0 else 0
    pnl = sum(t.get('realizedPnlUsd', 0) for t in filtered_trades)
    print(f'Syarat >= {min_wallets} Dompet SM di Entry | Total Trade: {total:2d} | Win: {len(w):2d} | Loss: {len(l):2d} | Win Rate: {wr:5.1f}% | Net PnL: ${pnl:+6.2f}')

print('\n========================================================================================')
print('               SIMULASI FILTER: BAGAIMANA JIKA MINIMAL USD ENTRY DINAIKKAN?             ')
print('========================================================================================')
for min_usd in [100, 200, 300, 500, 1000]:
    filtered_trades = []
    for t in closed:
        mint = t.get('mint')
        conv_list = convergences_by_mint.get(mint, [])
        conv = conv_list[0] if conv_list else {}
        usd_entry = conv.get('totalBuyUsd', 0)
        if usd_entry >= min_usd:
            filtered_trades.append(t)
    
    w = [t for t in filtered_trades if t.get('isWin') or t.get('realizedPnlUsd', 0) > 0]
    l = [t for t in filtered_trades if not t.get('isWin') and t.get('realizedPnlUsd', 0) <= 0]
    total = len(filtered_trades)
    wr = len(w)/total*100 if total > 0 else 0
    pnl = sum(t.get('realizedPnlUsd', 0) for t in filtered_trades)
    print(f'Syarat Inflow >= ${min_usd:4d} USD di Entry | Total Trade: {total:2d} | Win: {len(w):2d} | Loss: {len(l):2d} | Win Rate: {wr:5.1f}% | Net PnL: ${pnl:+6.2f}')
