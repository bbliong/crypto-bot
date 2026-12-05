import json
import subprocess

with open("data/all_winners_tick_breakdown.json") as f:
    winners = json.load(f)

with open("data/tick_by_tick_overnight_comparison.json") as f:
    rugs = json.load(f)["rugpullData"]

print("=== UJI FILTER BARU: SELL COUNT & SELL RATIO (BUKAN TOTAL TX) ===")

print("\n1. PADA KOIN PEMENANG (Harus 100% LOLOS / Masuk):")
win_passed = 0
for w in winners:
    sym = w.get("symbol")
    b5 = w.get("retailBuys5s", 0)
    s5 = w.get("retailSells5s", 0)
    tot5 = b5 + s5
    sell_pct = (s5 / tot5 * 100) if tot5 > 0 else 0
    
    # Kriteria lama Alpha: tot >= 12 (BLOCK SEMUA!)
    old_blocked = tot5 >= 12
    
    # Kriteria Benar MEV Gate:
    # Hanya block jika SELL >= 8 txs ATAU Sell Ratio >= 30%
    new_blocked = (s5 >= 8 or sell_pct >= 30.0)
    
    status_str = "❌ DI-BLOCK (SALAH!)" if old_blocked else "✅ LOLOS"
    new_status = "❌ DI-BLOCK" if new_blocked else "🟢 LOLOS MASUK"
    if not new_blocked: win_passed += 1
    
    print(f"  {sym:<18} | Tot: {tot5:2d} (B:{b5:2d}/S:{s5:2d}) | SellRatio: {sell_pct:4.1f}% | Kriteria Lama: {status_str} | Filter Baru: {new_status}")

print(f"\nHasil Filter Baru pada Pemenang: {win_passed}/{len(winners)} Lolos Masuk ({win_passed/len(winners)*100:.0f}%)")

print("\n2. PADA KOIN RUGPULL (Harus 100% DI-BLOCK):")
rug_blocked = 0
for name, ticks in rugs.items():
    ticks5 = [t for t in ticks if t["timeSec"] <= 5]
    b5 = sum(1 for t in ticks5 if t["role"] == "RETAIL" and t["action"] == "BUY")
    s5 = sum(1 for t in ticks5 if t["role"] == "RETAIL" and t["action"] == "SELL")
    tot5 = b5 + s5
    sell_pct = (s5 / tot5 * 100) if tot5 > 0 else 0
    
    new_blocked = (s5 >= 8 or sell_pct >= 30.0)
    new_status = "🛡️ DI-BLOCK (BERHASIL!)" if new_blocked else "⚠️ JEBOL"
    if new_blocked: rug_blocked += 1
    print(f"  {name:<24} | Tot: {tot5:2d} (B:{b5:2d}/S:{s5:2d}) | SellRatio: {sell_pct:4.1f}% | Filter Baru: {new_status}")

print(f"\nHasil Filter Baru pada Rugpull: {rug_blocked}/{len(rugs)} Berhasil Di-Block ({rug_blocked/len(rugs)*100:.0f}%)")
