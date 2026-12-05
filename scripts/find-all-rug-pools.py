import json, subprocess

cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-08 00:00:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

events = []
for line in res.stdout.split("\n"):
    if "Raw: " in line:
        try:
            d = json.loads(line[line.index("Raw: ") + 5:].strip())
            events.append(d)
        except: pass

# Target tokens to inspect
target_symbols = ["S&P500", "CULPER", "AI", "Lemon", "MAGGIE", "GOOBLO"]

tokens_map = {}
for e in events:
    mint = e.get("a")
    if not mint: continue
    if mint not in tokens_map: tokens_map[mint] = []
    tokens_map[mint].append(e)

identified_pools = []

for mint, evs in tokens_map.items():
    evs.sort(key=lambda x: x.get("t", 0))
    first = next((e for e in evs if e.get("e") == "buy"), None)
    if not first: continue
    sol = float(first.get("qa") or 0)
    usd = float(first.get("au") or 0)
    sym = first.get("bs") or first.get("bn") or mint[:8]
    
    if (sol >= 20 or usd >= 1800) and any(ts in sym for ts in target_symbols):
        dur = evs[-1].get("t", 0) - first.get("t", 0)
        pa = first.get("pa") or evs[0].get("pa")
        is_rug = dur < 130 and len(evs) <= 25
        identified_pools.append({
            "symbol": sym,
            "mint": mint,
            "pool": pa,
            "dur": dur,
            "trades": len(evs),
            "is_rug": is_rug,
            "t0": first.get("t", 0)
        })

identified_pools.sort(key=lambda x: (x["symbol"], x["t0"]))

print(f"Total Pools Teridentifikasi: {len(identified_pools)}\n")
for p in identified_pools:
    rug_str = "🔴 RUGPULL/SHORT" if p["is_rug"] else "🟢 WINNER/LONG"
    print(f"{p['symbol']:<10} | {rug_str} | Umur: {p['dur']:4d}s ({p['dur']/60:4.1f}m) | Trades: {p['trades']:3d} | Pool: {p['pool']}")

with open("data/all_rugpulls_pools.json", "w") as f:
    json.dump(identified_pools, f, indent=2)
