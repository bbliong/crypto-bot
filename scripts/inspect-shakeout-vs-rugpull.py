import json
import subprocess
import re

cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-08 00:00:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
assert proc.stdout is not None

events_by_mint = {}
for line in proc.stdout:
    if "Raw: " in line:
        try:
            d = json.loads(line[line.index("Raw: ") + 5:].strip())
            m = d.get("a")
            if m:
                if m not in events_by_mint: events_by_mint[m] = []
                events_by_mint[m].append(d)
        except: pass

tokens_to_compare = [
    # KELOMPOK RUGPULL
    {"name": "CURVD (Rugpull)", "mint": "As7LtfBT", "type": "RUG"},
    {"name": "BANK (Rugpull)", "mint": "BBv5ajTP", "type": "RUG"},
    {"name": "GTA (Rugpull)", "mint": "7m58ZYiQ", "type": "RUG"},
    {"name": "PERPULATOR (Rug)", "mint": "GeqCGpXe", "type": "RUG"},
    {"name": "69 (Rugpull)", "mint": "3uXpXFZf", "type": "RUG"},
    {"name": "RING Gen 1 (Rug)", "mint": "CqqW58Cg", "type": "RUG"},
    
    # KELOMPOK SHAKEOUT REBOUND (RUNNER)
    {"name": "VIBE Gen 1 (Rebound)", "mint": "AkSM8h6z", "type": "RUNNER"},
    {"name": "VIBE Gen 2 (Rebound)", "mint": "AsSsfuPL", "type": "RUNNER"},
    {"name": "Pepetide G1 (Runner)", "mint": "CsvsmGM3", "type": "RUNNER"},
    {"name": "FAIR (Runner)", "mint": "B3osEwi1", "type": "RUNNER"},
    {"name": "MEMEMAN (Runner)", "mint": "3VqLDzWc", "type": "RUNNER"}
]

print("="*115)
print("🔬 ANATOMI MEMATIKAN: MEMBEDAKAN SHAKEOUT REBOUND VS RUGPULL MATI TOTAL")
print("="*115)
print(f"{'TOKEN & TIPE':<22} | {'UKURAN SELL PERTAMA':<20} | {'SISA TOKEN WHALE':<18} | {'BUYBACK DALAM 5s':<20} | {'STATUS AKHIR'}")
print("="*115)

for item in tokens_to_compare:
    matched_mint = next((m for m in events_by_mint if m.startswith(item["mint"])), None)
    if not matched_mint: continue
    evs = events_by_mint[matched_mint]
    evs.sort(key=lambda x: (x.get("t", 0), int(x.get("si", 0) or 0)))
    first_buy = next((e for e in evs if e.get("e") == "buy"), None)
    if not first_buy: continue
    
    initial_tokens = float(first_buy.get("ba") or 0)
    whale_wallet = first_buy.get("ad")
    t0 = first_buy.get("t", 0)
    
    # Cari order sell pertama yang signifikan (>= 0.5 SOL)
    whale_sells = [e for e in evs[1:] if e.get("e") == "sell" and e.get("ad") == whale_wallet]
    if not whale_sells: continue
    
    first_major_sell = next((s for s in whale_sells if float(s.get("qa") or 0) >= 0.5), whale_sells[0])
    t_sell = first_major_sell.get("t", 0)
    dt_sell = t_sell - t0
    sol_sell = float(first_major_sell.get("qa") or 0)
    rem_tokens = float(first_major_sell.get("b") or 0)
    rem_pct = (rem_tokens / initial_tokens * 100) if initial_tokens > 0 else 0
    
    # Cek apakah ada BUYBACK dari whale dalam 5 detik setelah sell ini
    buybacks_5s = [e for e in evs if e.get("e") == "buy" and e.get("ad") == whale_wallet and 0 < (e.get("t", 0) - t_sell) <= 5]
    has_quick_buyback = len(buybacks_5s) > 0
    quick_bb_sol = sum(float(e.get("qa") or 0) for e in buybacks_5s)
    
    # Status akhir
    lifespan = evs[-1].get("t", 0) - t0
    
    bb_str = f"✅ ADA ({quick_bb_sol:.1f} SOL)" if has_quick_buyback else "❌ TIDAK ADA (0 SOL)"
    rem_str = f"{rem_pct:.1f}% sisa"
    sell_str = f"{sol_sell:.1f} SOL (+{dt_sell}s)"
    
    print(f"{item['name']:<22} | {sell_str:<20} | {rem_str:<18} | {bb_str:<20} | Lifespan: {lifespan}s ({item['type']})")
