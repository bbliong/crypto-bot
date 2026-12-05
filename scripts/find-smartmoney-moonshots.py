import json
from collections import defaultdict

# 1. Load native events
events = []
with open('data/smartmoney-native-events.jsonl') as f:
    for line in f:
        line = line.strip()
        if not line: continue
        try: events.append(json.loads(line))
        except: pass

print(f"Total native events: {len(events)}")

# 2. Track price history per mint
prices_by_mint = defaultdict(list)
buys_by_mint = defaultdict(list)
sells_by_mint = defaultdict(list)
first_seen = {}
token_meta = {}

for ev in events:
    mint = ev.get('mint')
    if not mint: continue
    ts = ev.get('timestamp', 0)
    price = ev.get('priceUsd', 0)
    usd = ev.get('amountUsd', 0)
    side = ev.get('side', 'buy')
    maker = ev.get('maker')
    sym = ev.get('symbol', 'UNKNOWN')
    
    if mint not in token_meta:
        token_meta[mint] = {'symbol': sym, 'first_price': price, 'first_ts': ts}
        
    if price > 0:
        prices_by_mint[mint].append((ts, price, usd, side, maker))
        
    if side == 'buy':
        buys_by_mint[mint].append(ev)
    else:
        sells_by_mint[mint].append(ev)

# Load CDP profiles cache
cache = {}
try:
    with open('data/smartmoney-tokens-cdp-cache.json') as f:
        cache = json.load(f)
except:
    pass

# Load generation info
gen_cache = {}
try:
    with open('data/token-generations-state.json') as f:
        gen_cache = json.load(f)
except:
    pass

# Analyze each token's peak multiple
token_analysis = []

for mint, plist in prices_by_mint.items():
    if len(plist) < 3: continue # Need at least a few price observations
    plist.sort(key=lambda x: x[0])
    
    first_p = plist[0][1]
    if first_p <= 0: continue
    
    # Calculate peak price and time to peak
    max_p = max(x[1] for x in plist)
    max_gain = ((max_p - first_p) / first_p) * 100
    
    # Find timestamp of max_p
    peak_item = next(x for x in plist if x[1] == max_p)
    sec_to_peak = (peak_item[0] - plist[0][0]) / 1000
    
    # Analyze smart money buyers in the first 3 minutes
    first_ts = plist[0][0]
    early_buys = [b for b in buys_by_mint[mint] if b.get('timestamp', 0) <= first_ts + 180 * 1000]
    early_makers = set(b.get('maker') for b in early_buys)
    early_vol_usd = sum(b.get('amountUsd', 0) for b in early_buys)
    
    # Check if there were early sells
    early_sells = [s for s in sells_by_mint[mint] if s.get('timestamp', 0) <= first_ts + 60 * 1000]
    
    sym = token_meta[mint]['symbol']
    norm_sym = sym.upper().trim() if hasattr(sym, 'trim') else sym.upper().strip()
    gen = 1
    if norm_sym in gen_cache:
        gen = gen_cache[norm_sym].get('generation', 1)
        
    prof = cache.get(mint, {})
    dev = prof.get('dev') or {}
    trader = prof.get('trader') or {}
    stat = prof.get('stat') or {}
    
    token_analysis.append({
        'mint': mint,
        'symbol': sym,
        'gen': gen,
        'first_price': first_p,
        'peak_price': max_p,
        'max_gain': max_gain,
        'sec_to_peak': sec_to_peak,
        'total_events': len(plist),
        'early_makers_count': len(early_makers),
        'early_vol_usd': early_vol_usd,
        'early_sells_count': len(early_sells),
        'bluechip_count': trader.get('bluechip_owner_count', 0),
        'twitter_renames': len(dev.get('twitter_name_change_history') or []),
        'dev_status': dev.get('creator_token_status', 'unknown'),
        'bundlers': trader.get('bundler_count', 0),
        'insiders': trader.get('insider_count', 0),
        'snipers': trader.get('sniper_count', 0),
        'is_wash': stat.get('is_wash_trading', False)
    })

token_analysis.sort(key=lambda x: x['max_gain'], reverse=True)

print(f"\n==========================================================================================")
print(f"🚀 TOP 15 KOIN SMART MONEY DENGAN LONJAKAN TERTINGGI (MELAMBUNG TINGGI)")
print(f"==========================================================================================")
print(f"{'Symbol':<12} | {'Max Gain (%)':<13} | {'Time to Peak':<12} | {'Gen':<5} | {'Makers (3m)':<12} | {'Early Buy ($)':<14} | {'Bluechips':<9} | {'Twitter Renames'}")
print("-" * 105)

for t in token_analysis[:15]:
    t_peak_str = f"{t['sec_to_peak']:.0f}s" if t['sec_to_peak'] < 120 else f"{t['sec_to_peak']/60:.1f}m"
    print(f"{t['symbol']:<12} | +{t['max_gain']:8.1f}%   | {t_peak_str:<12} | G{t['gen']:<4} | {t['early_makers_count']:<12} | ${t['early_vol_usd']:11.1f} | {t['bluechip_count']:<9} | {t['twitter_renames']}")

