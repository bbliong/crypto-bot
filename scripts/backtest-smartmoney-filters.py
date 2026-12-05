import json
from collections import defaultdict, Counter

# 1. Load data
with open('data/smartmoney-native-events.jsonl') as f:
    raw_events = [json.loads(line) for line in f if line.strip()]

with open('data/smartmoney-convergence-events.jsonl') as f:
    convergences = [json.loads(line) for line in f if line.strip()]

with open('data/dryrun-3scenarios-live.json') as f:
    live = json.load(f)

baseline = live.get('ap_smartmoney_convergence_30', {})
closed = baseline.get('closedTrades', [])

# Map convergences and raw events by mint
convergences_by_mint = defaultdict(list)
for c in convergences:
    m = c.get('mint')
    if m: convergences_by_mint[m].append(c)

raw_by_mint = defaultdict(list)
for r in raw_events:
    m = r.get('mint')
    if m: raw_by_mint[m].append(r)

# 2. Build enriched trade dataset
enriched_trades = []
for t in closed:
    mint = t.get('mint')
    sym = t.get('symbol')
    opened_at = t.get('openedAt', 0)
    closed_at = t.get('closedAt', 0)
    pnl = t.get('realizedPnlUsd', 0)
    roi = t.get('roiPct', 0)
    is_win = bool(t.get('isWin') or pnl > 0)
    reason = t.get('exitReason', '')
    
    # Matching convergence
    conv_list = convergences_by_mint.get(mint, [])
    conv = conv_list[0] if conv_list else {}
    
    entry_makers_count = conv.get('uniqueMakersCount', 0)
    entry_total_usd = conv.get('totalBuyUsd', 0)
    trades_in_conv = conv.get('trades', [])
    
    # Trades sorted
    trades_in_conv_sorted = sorted(trades_in_conv, key=lambda x: x.get('timestamp', 0))
    if len(trades_in_conv_sorted) >= 2:
        cadence_gap_s = (trades_in_conv_sorted[1].get('timestamp', 0) - trades_in_conv_sorted[0].get('timestamp', 0)) / 1000
    else:
        cadence_gap_s = 0.0
        
    conv_amts = [tr.get('amountUsd', 0) for tr in trades_in_conv]
    min_trade_usd = min(conv_amts) if conv_amts else 0.0
    max_trade_usd = max(conv_amts) if conv_amts else 0.0
    
    # Tags of makers involved in convergence
    all_conv_tags = set()
    for tr in trades_in_conv:
        for tag in tr.get('tags', []):
            all_conv_tags.add(tag)
            
    # Raw events up to openedAt
    raw_evs = sorted(raw_by_mint.get(mint, []), key=lambda x: x.get('timestamp', 0))
    raw_before_or_at_entry = [e for e in raw_evs if e.get('timestamp', 0) <= opened_at]
    
    # Early sells before entry
    early_sells = [e for e in raw_before_or_at_entry if e.get('side') == 'sell']
    early_sell_usd = sum(e.get('amountUsd', 0) for e in early_sells)
    
    # Follow-on makers within 15s and 30s of first buy
    first_buy_ts = trades_in_conv_sorted[0].get('timestamp', 0) if trades_in_conv_sorted else opened_at
    buys_15s = [e for e in raw_evs if e.get('side') == 'buy' and 0 <= (e.get('timestamp', 0) - first_buy_ts) <= 15000]
    buys_30s = [e for e in raw_evs if e.get('side') == 'buy' and 0 <= (e.get('timestamp', 0) - first_buy_ts) <= 30000]
    
    makers_15s = len(set(e.get('maker') for e in buys_15s if e.get('maker')))
    makers_30s = len(set(e.get('maker') for e in buys_30s if e.get('maker')))
    usd_15s = sum(e.get('amountUsd', 0) for e in buys_15s)
    usd_30s = sum(e.get('amountUsd', 0) for e in buys_30s)
    
    has_wash_trader = 'wash_trader' in all_conv_tags
    has_sandwich_bot = 'sandwich_bot' in all_conv_tags
    has_fresh_wallet = 'fresh_wallet' in all_conv_tags
    has_launchpad_smart = 'launchpad_smart' in all_conv_tags
    
    enriched_trades.append({
        'mint': mint,
        'symbol': sym,
        'opened_at': opened_at,
        'closed_at': closed_at,
        'pnl': pnl,
        'roi': roi,
        'is_win': is_win,
        'reason': reason,
        'entry_makers_count': entry_makers_count,
        'entry_total_usd': entry_total_usd,
        'cadence_gap_s': cadence_gap_s,
        'min_trade_usd': min_trade_usd,
        'max_trade_usd': max_trade_usd,
        'tags': all_conv_tags,
        'has_wash_trader': has_wash_trader,
        'has_sandwich_bot': has_sandwich_bot,
        'has_fresh_wallet': has_fresh_wallet,
        'has_launchpad_smart': has_launchpad_smart,
        'early_sells_count': len(early_sells),
        'early_sell_usd': early_sell_usd,
        'makers_15s': makers_15s,
        'makers_30s': makers_30s,
        'usd_15s': usd_15s,
        'usd_30s': usd_30s
    })

print(f'Dataset siap diuji: {len(enriched_trades)} transaksi closed.')
orig_wins = [t for t in enriched_trades if t['is_win']]
orig_losses = [t for t in enriched_trades if not t['is_win']]
orig_pnl = sum(t['pnl'] for t in enriched_trades)
print(f'Baseline Saat Ini: {len(enriched_trades)} trades | {len(orig_wins)}W / {len(orig_losses)}L | Win Rate: {len(orig_wins)/len(enriched_trades)*100:.1f}% | Net PnL: USD {orig_pnl:+.2f}\n')

# 3. Helper to evaluate a filter function
def evaluate_filter(name, filter_fn):
    passed = [t for t in enriched_trades if filter_fn(t)]
    if not passed:
        return {'name': name, 'trades': 0, 'wins': 0, 'losses': 0, 'wr': 0.0, 'pnl': 0.0, 'passed': []}
    w = [t for t in passed if t['is_win']]
    l = [t for t in passed if not t['is_win']]
    pnl = sum(t['pnl'] for t in passed)
    wr = len(w) / len(passed) * 100
    return {
        'name': name,
        'trades': len(passed),
        'wins': len(w),
        'losses': len(l),
        'wr': wr,
        'pnl': pnl,
        'passed': passed
    }

print('====================================================================================================')
print('                         PENGUJIAN FILTER TUNGGAL (SINGLE-FACTOR TEST)                              ')
print('====================================================================================================')

single_filters = [
    ('Filter 1: Blacklist Tag [wash_trader]', lambda t: not t['has_wash_trader']),
    ('Filter 2: Blacklist Tag [sandwich_bot]', lambda t: not t['has_sandwich_bot']),
    ('Filter 3: Blacklist Tag [wash_trader + sandwich_bot]', lambda t: not t['has_wash_trader'] and not t['has_sandwich_bot']),
    ('Filter 4: Blacklist Tag [fresh_wallet]', lambda t: not t['has_fresh_wallet']),
    ('Filter 5: Anti-Early-Sell (0 SM sells sebelum entry)', lambda t: t['early_sells_count'] == 0),
    ('Filter 6: Cadence Cepat (Gap Buy 1 & Buy 2 <= 1.0 detik)', lambda t: t['cadence_gap_s'] <= 1.0),
    ('Filter 7: Cadence Cepat (Gap Buy 1 & Buy 2 <= 3.0 detik)', lambda t: t['cadence_gap_s'] <= 3.0),
    ('Filter 8: Min Inflow Entry >= $150 USD', lambda t: t['entry_total_usd'] >= 150),
    ('Filter 9: Min Inflow Entry >= $200 USD', lambda t: t['entry_total_usd'] >= 200),
    ('Filter 10: Min Inflow Entry >= $300 USD', lambda t: t['entry_total_usd'] >= 300),
    ('Filter 11: Min Single Order >= $50 USD/wallet', lambda t: t['min_trade_usd'] >= 50),
    ('Filter 12: Follow-on Inflow (>= 3 SM Wallets dalam 15s)', lambda t: t['makers_15s'] >= 3),
    ('Filter 13: Follow-on Inflow (>= 3 SM Wallets dalam 30s)', lambda t: t['makers_30s'] >= 3),
    ('Filter 14: Follow-on Inflow (>= 4 SM Wallets dalam 30s)', lambda t: t['makers_30s'] >= 4),
    ('Filter 15: Whitelist Tag Wajib Ada [launchpad_smart]', lambda t: t['has_launchpad_smart']),
]

for name, fn in single_filters:
    res = evaluate_filter(name, fn)
    r_name = res['name']
    r_trades = res['trades']
    r_wins = res['wins']
    r_losses = res['losses']
    r_wr = res['wr']
    r_pnl = res['pnl']
    print(f'{r_name:55} | {r_trades:2d} Trd | {r_wins:2d}W / {r_losses:2d}L | WR: {r_wr:5.1f}% | Net PnL: USD {r_pnl:+.2f}')

print('\n====================================================================================================')
print('                     GRID SEARCH: KOMBINASI FILTER TERBAIK (MULTI-FACTOR MATRIX)                    ')
print('====================================================================================================')

combos = []

# Kombinasi 1: Clean Bot + Cadence Cepat
combos.append(('Kombinasi 1: Anti-Wash/Sandwich + Cadence <= 2s',
    lambda t: not t['has_wash_trader'] and not t['has_sandwich_bot'] and t['cadence_gap_s'] <= 2.0))

# Kombinasi 2: Clean Bot + Min Inflow >= $200
combos.append(('Kombinasi 2: Anti-Wash/Sandwich + Inflow >= $200',
    lambda t: not t['has_wash_trader'] and not t['has_sandwich_bot'] and t['entry_total_usd'] >= 200))

# Kombinasi 3: Clean Bot + Cadence <= 2s + Inflow >= $200
combos.append(('Kombinasi 3: Anti-Wash/Sandwich + Cadence <= 2s + Inflow >= $200',
    lambda t: not t['has_wash_trader'] and not t['has_sandwich_bot'] and t['cadence_gap_s'] <= 2.0 and t['entry_total_usd'] >= 200))

# Kombinasi 4: Clean Bot + Anti-Early-Sell + Cadence <= 2s
combos.append(('Kombinasi 4: Anti-Wash/Sandwich + 0 Early Sells + Cadence <= 2s',
    lambda t: not t['has_wash_trader'] and not t['has_sandwich_bot'] and t['early_sells_count'] == 0 and t['cadence_gap_s'] <= 2.0))

# Kombinasi 5: Clean Bot + 0 Early Sells + Follow-on >= 3 Wallets (15s)
combos.append(('Kombinasi 5: Anti-Wash/Sandwich + 0 Early Sells + >=3 Wallets in 15s',
    lambda t: not t['has_wash_trader'] and not t['has_sandwich_bot'] and t['early_sells_count'] == 0 and t['makers_15s'] >= 3))

# Kombinasi 6: Clean Bot + Launchpad Smart + Inflow >= $150
combos.append(('Kombinasi 6: Anti-Wash + Launchpad Smart + Inflow >= $150',
    lambda t: not t['has_wash_trader'] and not t['has_sandwich_bot'] and t['has_launchpad_smart'] and t['entry_total_usd'] >= 150))

# Kombinasi 7: Clean Bot + 0 Early Sells + Inflow >= $200 + Cadence <= 1s
combos.append(('Kombinasi 7: Anti-Wash + 0 Early Sells + Inflow >= $200 + Cadence <= 1s',
    lambda t: not t['has_wash_trader'] and not t['has_sandwich_bot'] and t['early_sells_count'] == 0 and t['entry_total_usd'] >= 200 and t['cadence_gap_s'] <= 1.0))

# Kombinasi 8: The Golden Smart Syndicate (Anti-Wash + Anti-Sandwich + 0 Sells + Follow-on >= 3 Wallets 30s + Cadence <= 2s)
combos.append(('Kombinasi 8 [GOLDEN SMART]: Anti-Wash/Sandwich + 0 Sells + >=3 Wallets 30s + Cad <= 2s',
    lambda t: not t['has_wash_trader'] and not t['has_sandwich_bot'] and t['early_sells_count'] == 0 and t['makers_30s'] >= 3 and t['cadence_gap_s'] <= 2.0))

results = []
for name, fn in combos:
    res = evaluate_filter(name, fn)
    results.append(res)
    r_name = res['name']
    r_trades = res['trades']
    r_wins = res['wins']
    r_losses = res['losses']
    r_wr = res['wr']
    r_pnl = res['pnl']
    print(f'{r_name:65} | {r_trades:2d} Trd | {r_wins:2d}W / {r_losses:2d}L | WR: {r_wr:5.1f}% | Net PnL: USD {r_pnl:+.2f}')

print('\n====================================================================================================')
print('                 RINCIAN TRANSAKSI DARI KOMBINASI FILTER TERBAIK (KOMBINASI 8)                      ')
print('====================================================================================================')
best = results[-1]
for t in best['passed']:
    status = 'WIN 🟢' if t['is_win'] else 'LOSS 🔴'
    sym = t['symbol']
    pnl = t['pnl']
    roi = t['roi']
    e_makers = t['entry_makers_count']
    e_usd = t['entry_total_usd']
    m30 = t['makers_30s']
    cad = t['cadence_gap_s']
    reason = t['reason']
    print(f'{status} {sym:<10} | PnL: USD {pnl:+.2f} ({roi:+5.1f}%) | Entry SM: {e_makers} dompet (${e_usd:5.1f}) | 30s SM: {m30} dompet | Cadence: {cad:.1f}s | Exit: {reason}')
