import json
import csv

# 1. Load Holders timeseries
print("Loading research-bundler-timeseries.jsonl...")
holders_map = {}
with open("data/research-bundler-timeseries.jsonl") as f:
    for line in f:
        try:
            d = json.loads(line)
            mint = d.get("mint")
            if not mint: continue
            if mint not in holders_map:
                holders_map[mint] = {
                    "h_0s": None,
                    "h_15s": None,
                    "h_30s": None,
                    "max_holders": 0,
                    "snipers_0s": 0,
                    "dev_pct_0s": 0,
                    "bundler_pct": 0
                }
            h = d.get("holders", 0)
            if h > holders_map[mint]["max_holders"]:
                holders_map[mint]["max_holders"] = h
            age = d.get("ageSeconds", 0)
            if age <= 5 and holders_map[mint]["h_0s"] is None:
                holders_map[mint]["h_0s"] = h
                holders_map[mint]["snipers_0s"] = d.get("snipers", 0)
                holders_map[mint]["dev_pct_0s"] = d.get("creator", 0)
            if 10 <= age <= 20 and holders_map[mint]["h_15s"] is None:
                holders_map[mint]["h_15s"] = h
            if 25 <= age <= 35 and holders_map[mint]["h_30s"] is None:
                holders_map[mint]["h_30s"] = h
            if d.get("bundlerPct", 0) > holders_map[mint]["bundler_pct"]:
                holders_map[mint]["bundler_pct"] = d.get("bundlerPct", 0)
        except:
            pass

print(f"Loaded holders timeseries for {len(holders_map)} mints.")

# 2. Match with 506 pools backtest
with open("data/full_whale_activity_backtest_500pools.csv") as f:
    pools = list(csv.DictReader(f))

matched = []
unmatched = []

for p in pools:
    mint = p["mint"]
    # check full mint or prefix match
    h_info = None
    if mint in holders_map:
        h_info = holders_map[mint]
    else:
        for full_m in holders_map:
            if full_m.startswith(mint):
                h_info = holders_map[full_m]
                break
                
    if h_info:
        p["h_0s"] = h_info["h_0s"] or 0
        p["h_15s"] = h_info["h_15s"] or p["h_0s"] or 0
        p["h_30s"] = h_info["h_30s"] or p["h_15s"] or 0
        p["max_holders"] = h_info["max_holders"] or 0
        p["snipers"] = h_info["snipers_0s"]
        p["bundler_pct"] = h_info["bundler_pct"]
        matched.append(p)
    else:
        unmatched.append(p)

print(f"Matched {len(matched)} pools with exact holder data.")

# 3. Analyze:
# In WINNERS vs LOSERS:
# How many unique buyers at 15s?
# How many unique buyers at 30s?
# How many peak holders?
win_pools = [p for p in matched if "WIN" in p["outcome"]]
loss_pools = [p for p in matched if "LOSS" in p["outcome"]]

def avg(lst, key):
    vals = [float(x.get(key, 0)) for x in lst if x.get(key) is not None]
    return sum(vals) / max(1, len(vals))

print("\n" + "="*85)
print("KOMPARASI UNIK BUYER (HOLDERS) ANTARA WINNER VS LOSER / RUGPULL:")
print("="*85)
print(f"1. Koin WINNER (+30% TP) [Total: {len(win_pools)} pools]:")
print(f"   - Rata-rata Unik Buyer di 15s : {avg(win_pools, 'h_15s'):.1f} holders")
print(f"   - Rata-rata Unik Buyer di 30s : {avg(win_pools, 'h_30s'):.1f} holders")
print(f"   - Pertumbuhan Buyer 15s->30s : +{avg(win_pools, 'h_30s') - avg(win_pools, 'h_15s'):.1f} buyer baru")
print(f"   - Rata-rata Puncak Holder    : {avg(win_pools, 'max_holders'):.1f} holders")

print(f"\n2. Koin LOSER / RUGPULL (-15% SL) [Total: {len(loss_pools)} pools]:")
print(f"   - Rata-rata Unik Buyer di 15s : {avg(loss_pools, 'h_15s'):.1f} holders")
print(f"   - Rata-rata Unik Buyer di 30s : {avg(loss_pools, 'h_30s'):.1f} holders")
print(f"   - Pertumbuhan Buyer 15s->30s : +{avg(loss_pools, 'h_30s') - avg(loss_pools, 'h_15s'):.1f} buyer baru")
print(f"   - Rata-rata Puncak Holder    : {avg(loss_pools, 'max_holders'):.1f} holders")
print("="*85)
