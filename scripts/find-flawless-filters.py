import json
from collections import defaultdict

with open('data/smartmoney-native-events.jsonl') as f:
    raw_events = [json.loads(line) for line in f if line.strip()]

with open('data/dryrun-3scenarios-live.json') as f:
    live = json.load(f)

baseline = live.get('ap_smartmoney_convergence_30', {})
b_closed = baseline.get('closedTrades', [])

raw_by_mint = defaultdict(list)
for e in raw_events:
    m = e.get('mint')
    if m: raw_by_mint[m].append(e)

with open('data/smartmoney-convergence-events.jsonl') as f:
    convergences = [json.loads(line) for line in f if line.strip()]

convergences_by_mint = defaultdict(list)
for c in convergences:
    m = c.get('mint')
    if m: convergences_by_mint[m].append(c)

enriched = []
for t in b_closed:
    m = t.get('mint')
    evs = sorted(raw_by_mint.get(m, []), key=lambda x: x.get('timestamp', 0))
    buys = [e for e in evs if e.get('side') == 'buy']
    sells = [e for e in evs if e.get('side') == 'sell']
    tags = set(tag for e in evs for tag in e.get('tags', []))
    
    conv_list = convergences_by_mint.get(m, [])
    conv = conv_list[0] if conv_list else {}
    
    opened = t.get('openedAt', 0)
    early_sells = [s for s in sells if s.get('timestamp', 0) <= opened]
    
    gap = 0.0
    if len(buys) >= 2:
        gap = (buys[1].get('timestamp', 0) - buys[0].get('timestamp', 0)) / 1000.0
        
    pnl = t.get('realizedPnlUsd', 0)
    roi = t.get('roiPct', 0)
    is_win = bool(t.get('isWin') or pnl > 0)
    
    conv_trades = conv.get('trades', [])
    amts = [tr.get('amountUsd', 0) for tr in conv_trades]
    min_trade = min(amts) if amts else 0.0
    total_inflow = conv.get('totalBuyUsd', 0.0)
    unique_makers_entry = conv.get('uniqueMakersCount', 0)
    
    enriched.append({
        'symbol': t.get('symbol', 'UNKNOWN'),
        'mint': m,
        'pnl': pnl,
        'roi': roi,
        'is_win': is_win,
        'tags': tags,
        'has_wash': 'wash_trader' in tags,
        'has_sandwich': 'sandwich_bot' in tags,
        'has_launchpad_smart': 'launchpad_smart' in tags,
        'has_smart_degen': 'smart_degen' in tags,
        'early_sells': len(early_sells),
        'gap': gap,
        'total_inflow': total_inflow,
        'min_trade': min_trade,
        'makers_entry': unique_makers_entry,
        'reason': t.get('exitReason', '')
    })

print(f"Total Enriched Trades: {len(enriched)}")

# Ruleset 1: The Conviction Inflow (Inflow >= $300, 0 Sells, Anti-Wash/Sandwich, Gap <= 1.0s)
def rule_1(t):
    return (not t['has_wash'] and 
            not t['has_sandwich'] and 
            t['early_sells'] == 0 and 
            t['gap'] <= 1.0 and 
            t['total_inflow'] >= 300.0)

# Ruleset 2: The Fast Launchpad Snatcher (Launchpad Smart tag, Inflow >= $200, Gap <= 1.0s, 0 Sells, Anti-Wash)
def rule_2(t):
    return (not t['has_wash'] and 
            not t['has_sandwich'] and 
            t['has_launchpad_smart'] and 
            t['early_sells'] == 0 and 
            t['gap'] <= 1.0 and 
            t['total_inflow'] >= 200.0)

# Ruleset 3: High-Conviction Single Order (Min Trade >= $100/wallet, 0 Sells, Anti-Wash/Sandwich, Gap <= 1.0s)
def rule_3(t):
    return (not t['has_wash'] and 
            not t['has_sandwich'] and 
            t['early_sells'] == 0 and 
            t['min_trade'] >= 100.0 and 
            t['gap'] <= 1.0)

# Ruleset 4: Balanced Syndicate (Inflow >= $250, 0 Sells, Anti-Wash/Sandwich, Gap <= 2.0s)
def rule_4(t):
    return (not t['has_wash'] and 
            not t['has_sandwich'] and 
            t['early_sells'] == 0 and 
            t['gap'] <= 2.0 and 
            t['total_inflow'] >= 250.0)

# Ruleset 5: Conservative Elite (Launchpad Smart, Min Trade >= $80, Inflow >= $250, 0 Sells, Anti-Wash/Sandwich)
def rule_5(t):
    return (not t['has_wash'] and 
            not t['has_sandwich'] and 
            t['has_launchpad_smart'] and 
            t['early_sells'] == 0 and 
            t['min_trade'] >= 80.0 and 
            t['total_inflow'] >= 250.0)

rules = [
    ("Ruleset 1: Conviction Inflow (>= $300 & Gap <= 1s)", rule_1),
    ("Ruleset 2: Fast Launchpad Snatcher (Launchpad + >= $200 & Gap <= 1s)", rule_2),
    ("Ruleset 3: Big Single Order (Min >= $100/order & Gap <= 1s)", rule_3),
    ("Ruleset 4: Balanced Syndicate (>= $250 & Gap <= 2s)", rule_4),
    ("Ruleset 5: Elite Launchpad (Launchpad + Min >= $80 + Inflow >= $250)", rule_5)
]

for name, rule in rules:
    passed = [t for t in enriched if rule(t)]
    w = [t for t in passed if t['is_win']]
    l = [t for t in passed if not t['is_win']]
    pnl = sum(t['pnl'] for t in passed)
    wr = (len(w) / len(passed) * 100.0) if passed else 0.0
    print("----------------------------------------------------------------------------------------------------")
    print(f"{name}")
    print(f"Hasil: {len(passed)} Trades | {len(w)} Win / {len(l)} Loss | Win Rate: {wr:.1f}% | Net PnL: USD {pnl:+.2f}")
    print("Detail Transaksi yang Lolos:")
    for pt in passed:
        st = "🟢 WIN " if pt['is_win'] else "🔴 LOSS"
        sym = pt['symbol']
        p = pt['pnl']
        r = pt['roi']
        inf = pt['total_inflow']
        g = pt['gap']
        res = pt['reason']
        print(f"   [{st}] {sym:<10} | PnL: USD {p:+.2f} ({r:+5.1f}%) | Inflow: ${inf:5.1f} | Gap: {g:.1f}s | Exit: {res}")
    print()
