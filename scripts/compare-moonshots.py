import json
import collections

cache = json.load(open('data/smartmoney-tokens-cdp-cache.json'))

events_by_mint = collections.defaultdict(list)
with open('data/smartmoney-native-events.jsonl') as f:
    for line in f:
        line = line.strip()
        if not line: continue
        try:
            ev = json.loads(line)
            mint = ev.get('tokenAddress') or ev.get('address') or ev.get('mint')
            if mint:
                events_by_mint[mint].append(ev)
        except:
            pass

stats = []
for mint, cdp in cache.items():
    evs = events_by_mint.get(mint, [])
    if not evs: continue
    evs.sort(key=lambda x: x.get('timestamp') or 0)
    prices = [float(x.get('priceUsd') or 0) for x in evs if float(x.get('priceUsd') or 0) > 0]
    if len(prices) < 2: continue
    p0 = prices[0]
    p_max = max(prices)
    gain_pct = ((p_max - p0) / p0) * 100.0
    
    trader = cdp.get('trader') or {}
    dev = cdp.get('dev') or {}
    sec = cdp.get('sec') or {}
    stat = cdp.get('stat') or {}
    
    bluechip = trader.get('bluechip_owner_count', 0) or 0
    renowned = trader.get('renowned_count', 0) or 0
    smart_degen = trader.get('smart_degen_count', 0) or 0
    fresh = trader.get('fresh_wallet_count', 0) or 0
    insider = trader.get('insider_count', 0) or 0
    
    renames = dev.get('twitter_rename_count', 0) or 0
    creator_status = dev.get('creator_token_status', '')
    
    top10 = float(stat.get('top_10_holder_rate') or 0) * 100.0
    creator_hold = float(stat.get('creator_hold_rate') or 0) * 100.0
    fresh_rate = float(stat.get('fresh_wallet_rate') or 0) * 100.0
    entrapment = float(stat.get('top_entrapment_trader_percentage') or 0) * 100.0
    rat_rate = float(stat.get('top_rat_trader_percentage') or 0) * 100.0
    holders = int(stat.get('holder_count') or 0)
    
    t0 = evs[0].get('timestamp', 0)
    early_buys = [x for x in evs if (x.get('side') == 'buy' or x.get('event_type') == 'buy') and (x.get('timestamp', 0) - t0) <= 180000]
    makers = len(set(x.get('maker') for x in early_buys if x.get('maker')))
    early_vol = sum(float(x.get('amountUsd') or x.get('amount_usd') or 0) for x in early_buys)
    
    time_to_peak = 0
    for x in evs:
        if float(x.get('priceUsd') or 0) == p_max:
            time_to_peak = (x.get('timestamp', 0) - t0) / 1000.0 # seconds
            break

    stats.append({
        'mint': mint,
        'symbol': evs[0].get('tokenSymbol') or evs[0].get('symbol'),
        'gain_pct': gain_pct,
        'time_to_peak': time_to_peak,
        'bluechip': bluechip,
        'renowned': renowned,
        'smart_degen': smart_degen,
        'fresh': fresh,
        'insider': insider,
        'renames': renames,
        'creator_status': creator_status,
        'top10': top10,
        'creator_hold': creator_hold,
        'fresh_rate': fresh_rate,
        'entrapment': entrapment,
        'rat_rate': rat_rate,
        'holders': holders,
        'makers': makers,
        'early_vol': early_vol
    })

print(f"Total analyzed tokens in cache: {len(stats)}")

def analyze_cohort(name, items):
    if not items:
        print(f"{name}: 0")
        return
    n = len(items)
    print("=" * 60)
    print(f"📊 {name} (N = {n})")
    print("=" * 60)
    print(f"  Avg Max Gain: +{sum(x['gain_pct'] for x in items)/n:.1f}%")
    print(f"  Avg Time to Peak: {sum(x['time_to_peak'] for x in items)/n / 60:.1f} minutes")
    print(f"  Avg Bluechip Owners: {sum(x['bluechip'] for x in items)/n:.1f}")
    print(f"  Avg Renowned Owners: {sum(x['renowned'] for x in items)/n:.1f}")
    print(f"  Avg Smart Degens: {sum(x['smart_degen'] for x in items)/n:.1f}")
    print(f"  Avg Early Inflow (3m): ${sum(x['early_vol'] for x in items)/n:.1f}")
    print(f"  Avg Makers (3m): {sum(x['makers'] for x in items)/n:.1f}")
    print(f"  Avg Holders Count: {sum(x['holders'] for x in items)/n:.0f}")
    print(f"  Avg Top 10%: {sum(x['top10'] for x in items)/n:.1f}%")
    print(f"  Avg Entrapment Ratio: {sum(x['entrapment'] for x in items)/n:.2f}%")
    print(f"  Avg Rat / Insider Rate: {sum(x['rat_rate'] for x in items)/n:.2f}%")
    clean_dev = sum(1 for x in items if x['renames'] == 0) / n * 100
    print(f"  Clean Dev (0 renames): {clean_dev:.1f}%")
    creator_closed = sum(1 for x in items if x['creator_status'] == 'creator_close') / n * 100
    print(f"  Dev DUMPED/CLOSED: {creator_closed:.1f}%")

moonshots = [x for x in stats if x['gain_pct'] >= 500]
high_runners = [x for x in stats if 100 <= x['gain_pct'] < 500]
mediocre = [x for x in stats if 20 <= x['gain_pct'] < 100]
flops = [x for x in stats if x['gain_pct'] < 20]

analyze_cohort("MEGA-MOONSHOTS (>= +500%)", moonshots)
analyze_cohort("STRONG RUNNERS (+100% s/d +500%)", high_runners)
analyze_cohort("MEDIOCRE (+20% s/d +100%)", mediocre)
analyze_cohort("FLOPS / RUGS (< +20%)", flops)
