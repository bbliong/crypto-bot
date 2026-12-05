import json

with open("data/tick_by_tick_overnight_comparison.json") as f:
    rug_data = json.load(f)["rugpullData"]

with open("data/all_winners_tick_breakdown.json") as f:
    winner_data = json.load(f)

print("="*120)
print(f"{'KATEGORI & TOKEN':<24} | {'JAM (WIB)':<11} | {'5 DETIK PERTAMA':<16} | {'10 DETIK PERTAMA':<16} | {'RASIO JUAL (10s)':<17} | {'HASIL & UMUR'}")
print("="*120)

# 1. Tampilkan Koin Rugpull
print("🔴 KELOMPOK KOIN RUGPULL / UMPAN (Mati Kilat < 120s):")
print("-"*120)

for name, ticks in rug_data.items():
    ticks5 = [t for t in ticks if t["timeSec"] <= 5]
    ticks10 = [t for t in ticks if t["timeSec"] <= 10]
    
    b5 = sum(1 for t in ticks5 if t["role"] == "RETAIL" and t["action"] == "BUY")
    s5 = sum(1 for t in ticks5 if t["role"] == "RETAIL" and t["action"] == "SELL")
    
    b10 = sum(1 for t in ticks10 if t["role"] == "RETAIL" and t["action"] == "BUY")
    s10 = sum(1 for t in ticks10 if t["role"] == "RETAIL" and t["action"] == "SELL")
    
    tot10 = b10 + s10
    sell_pct10 = (s10 / tot10 * 100) if tot10 > 0 else 0
    
    # Umur
    withdraw = next((t for t in ticks if "WITHDRAW" in t["action"] or (t["role"] == "DEV" and t["idx"] > 1)), None)
    dur = withdraw["timeSec"] if withdraw else (ticks[-1]["timeSec"] if ticks else 0)
    
    ratio_str = f"{s10} Sell / {tot10} tx ({sell_pct10:.0f}%)"
    f5_str = f"{b5} BUY / {s5} SELL"
    f10_str = f"{b10} BUY / {s10} SELL"
    outcome = f"🔴 Rugpull di Detik {dur}s"
    
    print(f"{name:<24} | {'Subuh/Pagi':<11} | {f5_str:<16} | {f10_str:<16} | {ratio_str:<17} | {outcome}")

print("\n" + "="*120)
print("🟢 KELOMPOK KOIN PEMENANG / MAIN POOL (Hidup Panjang 10 - 45 Menit):")
print("-"*120)

for w in winner_data:
    name = w["symbol"]
    jam = w["timeWib"]
    b5 = w["retailBuys5s"]
    s5 = w["retailSells5s"]
    b10 = w["retailBuys10s"]
    s10 = w["retailSells10s"]
    tot10 = b10 + s10
    sell_pct10 = (s10 / tot10 * 100) if tot10 > 0 else 0
    
    ratio_str = f"{s10} Sell / {tot10} tx ({sell_pct10:.1f}%)"
    f5_str = f"{b5} BUY / {s5} SELL"
    f10_str = f"{b10} BUY / {s10} SELL"
    outcome = f"🟢 Main Pool (Hidup Panjang)"
    
    print(f"{name:<24} | {jam:<11} | {f5_str:<16} | {f10_str:<16} | {ratio_str:<17} | {outcome}")

print("="*120)
