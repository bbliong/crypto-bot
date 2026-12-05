import json

with open('data/smartmoney-tokens-cdp-cache.json') as f:
    cache = json.load(f)

# Load all 239 unique trades
all_trades = []
seen_trades = set()

for path in [
    'data/backup-dryrun-before-escalation-reset-1795273538049.json',
    'data/backup-dryrun-before-smartwhale-reset-1795282864304.json',
    'data/dryrun-3scenarios-live.json'
]:
    with open(path) as f:
        d = json.load(f)
    for k in ['ap_smartmoney_convergence_30', 'ap_smartmoney_convergence_30_g']:
        for t in d.get(k, {}).get('closedTrades', []):
            trade_id = (t.get('mint'), t.get('openedAt'))
            if trade_id not in seen_trades:
                seen_trades.add(trade_id)
                all_trades.append(t)

print(f"Total trades: {len(all_trades)}")

# Let's inspect the 13 rugpulls that survived Filter 4
rugs_survived = []
for t in all_trades:
    mint = t.get('mint')
    prof = cache.get(mint, {})
    dev = prof.get('dev') or {}
    trader = prof.get('trader') or {}
    stat = prof.get('stat') or {}
    
    renames = len(dev.get('twitter_name_change_history') or [])
    if renames > 0: continue
    if stat.get('is_wash_trading') is True: continue
    insiders = trader.get('insider_count', 0)
    if insiders >= 8: continue
    dev_status = dev.get('creator_token_status')
    bluechips = trader.get('bluechip_owner_count', 0)
    if dev_status == 'creator_close' and bluechips < 1: continue
    
    if t.get('roiPct', 0) <= -80.0:
        rugs_survived.append((t, prof))

print(f"\nAnalyzing the {len(rugs_survived)} rugpulls that passed Filter 4:")
for t, prof in rugs_survived[:13]:
    sym = t.get('tokenSymbol') or t.get('symbol')
    dev = prof.get('dev') or {}
    trader = prof.get('trader') or {}
    bundler = prof.get('bundler') or {}
    stat = prof.get('stat') or {}
    sec = prof.get('sec') or {}
    
    print(f"  {sym:<10} | Bundler: {trader.get('bundler_count')} ({bundler.get('bundler_hold_ratio')}%) | Snipers: {trader.get('sniper_count')} | Bluechip: {trader.get('bluechip_owner_count')} | Dev Bal: {dev.get('creator_token_balance')} | Top10: {dev.get('top_10_holder_rate')}")

