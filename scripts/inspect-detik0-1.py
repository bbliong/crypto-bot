import json

with open("data/tick_by_tick_overnight_comparison.json") as f:
    data = json.load(f)

rugs = data["rugpullData"]
winners = data["winnerData"]

print("=== DETAIL TRANSAKSI DI DETIK KE-0 DAN DETIK KE-1 ===")
print("\n🔴 PADA KOIN RUGPULL:")
for name, ticks in rugs.items():
    t0_1 = [t for t in ticks if t["timeSec"] <= 1]
    rb = [t for t in t0_1 if t["role"] == "RETAIL" and t["action"] == "BUY"]
    rs = [t for t in t0_1 if t["role"] == "RETAIL" and t["action"] == "SELL"]
    dev = [t for t in t0_1 if t["role"] == "DEV"]
    print(f"  • {name:<20}: Detik 0-1 ada {len(rb)} Sniper BUY | {len(rs)} Sniper SELL | DEV: {len(dev)} tx")

print("\n🟢 PADA KOIN PEMENANG:")
# Periksa dari all_winners_tick_breakdown.json
with open("data/all_winners_tick_breakdown.json") as f:
    wdata = json.load(f)

for w in wdata:
    sec0 = w["secBySec"].get("0", {"rb":0, "rs":0})
    sec1 = w["secBySec"].get("1", {"rb":0, "rs":0})
    rb_01 = sec0["rb"] + sec1["rb"]
    rs_01 = sec0["rs"] + sec1["rs"]
    print(f"  • {w['symbol']:<20}: Detik 0-1 ada {rb_01} Retail BUY | {rs_01} Retail SELL")
