import json, subprocess

cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-09 00:00:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

events = []
for line in res.stdout.split("\n"):
    if "Raw: " in line:
        try:
            d = json.loads(line[line.index("Raw: ") + 5:].strip())
            events.append(d)
        except: pass

tokens_by_mint = {}
for e in events:
    mint = e.get("a")
    if not mint: continue
    if mint not in tokens_by_mint: tokens_by_mint[mint] = []
    tokens_by_mint[mint].append(e)

winners = [
    {"name": "BTC Gen 1", "mint": "FUr5mtyC"},
    {"name": "BTC Gen 2", "mint": "FKNUUwT5"},
    {"name": "STOKE", "mint": "Es3DeJ3B"},
    {"name": "NVIDIH", "mint": "BxuQDpS3"},
    {"name": "PUSSY", "mint": "4viip4K7"},
    {"name": "S&P500 Gen 2", "mint": "4d9vyC8y"},
    {"name": "Trademark Gen 4", "mint": "PEY1xp5F"},
    {"name": "AI Gen 1", "mint": "DGzftTVE"},
    {"name": "QUINN Gen 1", "mint": "GxYLVUNa"},
    {"name": "QUINN Gen 2", "mint": "6Yu2NyeD"}
]

print("=== SIMULASI STRATEGI 'WHALE SELL DUMP TRIGGER' PADA 10 KOIN WINNER ===\n")

# Kita uji 3 Aturan Exit Berdasarkan Pola Sell Whale:
# Model 1: Exit saat Whale Sell Beruntun >= 2x
# Model 2: Exit saat Whale Sell Beruntun >= 3x ATAU Sell Tunggal >= 2.5 SOL
# Model 3: Trailing Stop: Setelah gain >= +100%, pasang trailing -20% dari puncak ATAU Whale Sell >= 3x

def run_simulation(model_type):
    results = []
    for w in winners:
        matched = next((m for m in tokens_by_mint if m.startswith(w["mint"])), None)
        if not matched: continue
        evs = tokens_by_mint[matched]
        evs.sort(key=lambda x: x.get("t", 0))
        first = next((e for e in evs if e.get("e") == "buy"), None)
        if not first: continue
        
        t0 = first.get("t", 0)
        p0 = float(first.get("pu") or 0)
        
        entry_price = p0
        peak_price = p0
        exit_price = p0
        exit_time = 0
        exit_reason = ""
        
        consecutive_sells = 0
        
        # Mulai observasi dari transaksi setelah first buy
        for e in evs[1:]:
            p = float(e.get("pu") or 0)
            if p <= 0: continue
            if p > peak_price: peak_price = p
            
            act = e.get("e")
            sol = float(e.get("qa") or 0)
            usd = float(e.get("au") or 0)
            age = e.get("t", 0) - t0
            
            if act == "sell":
                consecutive_sells += 1
            else:
                consecutive_sells = 0
                
            cur_gain = ((p - entry_price) / entry_price) * 100
            drop_from_peak = ((peak_price - p) / peak_price) * 100
            
            # Evaluasi Trigger Berdasarkan Model
            should_exit = False
            
            if model_type == "MODEL_1_SELL_STREAK_2":
                if consecutive_sells >= 2 and cur_gain > 0:
                    should_exit = True
                    exit_reason = f"Whale Sell 2x Beruntun ({consecutive_sells}x)"
            elif model_type == "MODEL_2_SELL_STREAK_3_OR_2SOL":
                if (consecutive_sells >= 3 or sol >= 2.5) and cur_gain > 0:
                    should_exit = True
                    exit_reason = f"Whale Sell {consecutive_sells}x / Sell {sol:.1f} SOL"
            elif model_type == "MODEL_3_TRAILING_RIDE":
                # Kunci: Biarkan lari! Hanya aktifkan rem jika sudah cuan >= +100% atau Whale buang besar
                if cur_gain >= 100.0:
                    if drop_from_peak >= 20.0:
                        should_exit = True
                        exit_reason = f"Trailing Stop -20% dari Peak (${peak_price:.8f} -> ${p:.8f})"
                    elif consecutive_sells >= 3:
                        should_exit = True
                        exit_reason = f"Whale Sell 3x Beruntun ({consecutive_sells}x)"
                elif consecutive_sells >= 3 and cur_gain >= 30.0:
                    should_exit = True
                    exit_reason = f"Whale Sell 3x (Safety Cut di +{cur_gain:.1f}%)"
                    
            if should_exit:
                exit_price = p
                exit_time = age
                break
                
        # Jika sampai akhir koin tidak exit, exit di last trade
        if exit_time == 0:
            last_ev = evs[-1]
            exit_price = float(last_ev.get("pu") or 0)
            exit_time = last_ev.get("t", 0) - t0
            exit_reason = "Sampai Akhir Kolam"
            
        roi = ((exit_price - entry_price) / entry_price) * 100
        max_possible_roi = ((peak_price - entry_price) / entry_price) * 100
        
        # Hitung modal $5 jadi berapa
        final_usd = 5.0 * (1 + roi/100) - 0.05 # dipotong gas fee
        pnl_usd = final_usd - 5.0
        
        results.append({
            "name": w["name"],
            "p0": entry_price,
            "exit_p": exit_price,
            "peak_p": peak_price,
            "roi": roi,
            "max_roi": max_possible_roi,
            "time_sec": exit_time,
            "pnl_usd": pnl_usd,
            "final_usd": final_usd,
            "reason": exit_reason
        })
    return results

print("-" * 115)
print("HASIL MODEL 1: EXIT SAAT WHALE SELL 2X BERUNTUN")
print("-" * 115)
m1 = run_simulation("MODEL_1_SELL_STREAK_2")
for r in m1:
    print(f"  {r['name']:<18} | ROI: {r['roi']:+7.1f}% (Peak: +{r['max_roi']:.0f}%) | Modal $5 -> ${r['final_usd']:.2f} (PnL: {r['pnl_usd']:+5.2f}) | Keluar di {r['time_sec']//60}:{r['time_sec']%60:02d}m | {r['reason']}")
avg_m1_roi = sum(x["roi"] for x in m1) / len(m1)
tot_m1_pnl = sum(x["pnl_usd"] for x in m1)
print(f"-> Rata-rata ROI: {avg_m1_roi:+6.1f}% | Total PnL Modal $5x10: ${tot_m1_pnl:+6.2f}")

print("\n" + "-" * 115)
print("HASIL MODEL 2: EXIT SAAT WHALE SELL 3X BERUNTUN ATAU SELL TUNGGAL >= 2.5 SOL")
print("-" * 115)
m2 = run_simulation("MODEL_2_SELL_STREAK_3_OR_2SOL")
for r in m2:
    print(f"  {r['name']:<18} | ROI: {r['roi']:+7.1f}% (Peak: +{r['max_roi']:.0f}%) | Modal $5 -> ${r['final_usd']:.2f} (PnL: {r['pnl_usd']:+5.2f}) | Keluar di {r['time_sec']//60}:{r['time_sec']%60:02d}m | {r['reason']}")
avg_m2_roi = sum(x["roi"] for x in m2) / len(m2)
tot_m2_pnl = sum(x["pnl_usd"] for x in m2)
print(f"-> Rata-rata ROI: {avg_m2_roi:+6.1f}% | Total PnL Modal $5x10: ${tot_m2_pnl:+6.2f}")

print("\n" + "-" * 115)
print("HASIL MODEL 3: 'THE WAVE RIDER' (TAHAN MENUJU PEAK + TRAILING -20% DARI PUNCAK)")
print("-" * 115)
m3 = run_simulation("MODEL_3_TRAILING_RIDE")
for r in m3:
    print(f"  {r['name']:<18} | ROI: {r['roi']:+7.1f}% (Peak: +{r['max_roi']:.0f}%) | Modal $5 -> ${r['final_usd']:.2f} (PnL: {r['pnl_usd']:+5.2f}) | Keluar di {r['time_sec']//60}:{r['time_sec']%60:02d}m | {r['reason']}")
avg_m3_roi = sum(x["roi"] for x in m3) / len(m3)
tot_m3_pnl = sum(x["pnl_usd"] for x in m3)
print(f"-> Rata-rata ROI: {avg_m3_roi:+6.1f}% | Total PnL Modal $5x10: ${tot_m3_pnl:+6.2f}")
