import json

with open("data/tick_by_tick_overnight_comparison.json") as f:
    data = json.load(f)

rugpulls = data["rugpullData"]
winners = data["winnerData"]

print("="*100)
print("=== FORENSIK TICK-BY-TICK SELURUH KOIN RUGPULL (DETIK DEMI DETIK HINGGA MATI) ===")
print("="*100)

for name, ticks in rugpulls.items():
    if not ticks: continue
    
    # Cari kapan withdraw / rugpull terjadi
    withdraw_tick = next((t for t in ticks if "WITHDRAW" in t["action"] or (t["role"] == "DEV" and t["idx"] > 1)), None)
    t_end = withdraw_tick["timeSec"] if withdraw_tick else ticks[-1]["timeSec"]
    
    # Kelompokkan per detik
    second_map = {}
    for t in ticks:
        sec = t["timeSec"]
        if sec > t_end: continue # Hanya sampai detik rugpull
        if sec not in second_map:
            second_map[sec] = []
        second_map[sec].append(t)
        
    print(f"\n🪙 TOKEN: {name} (Umur Hidup: {t_end} Detik | Total Ticks Sampai Rugpull: {sum(len(v) for v in second_map.values())} tx)")
    print(f"   -> Waktu Rugpull Dev: Detik ke-{t_end}s (Tx #{withdraw_tick['idx'] if withdraw_tick else len(ticks)})")
    
    # Tampilkan timeline per detik secara ringkas
    active_seconds = sorted(second_map.keys())
    print("   -> Kronologi Detik per Detik:")
    
    prev_sec = -1
    for sec in active_seconds:
        # Cek jeda / keheningan
        if prev_sec != -1 and (sec - prev_sec) > 3:
            print(f"      ⏳ [KEHENINGAN / TIDAK ADA TRADE] Selama {sec - prev_sec - 1} detik (Detik ke-{prev_sec+1} s/d {sec-1})")
            
        txs = second_map[sec]
        whale_buys = sum(1 for x in txs if x["role"] == "WHALE" and x["action"] == "BUY")
        whale_sells = sum(1 for x in txs if x["role"] == "WHALE" and x["action"] == "SELL")
        retail_buys = sum(1 for x in txs if x["role"] == "RETAIL" and x["action"] == "BUY")
        retail_sells = sum(1 for x in txs if x["role"] == "RETAIL" and x["action"] == "SELL")
        dev_acts = sum(1 for x in txs if x["role"] == "DEV")
        
        summary_parts = []
        if dev_acts: summary_parts.append(f"DEV: {dev_acts} tx")
        if whale_buys: summary_parts.append(f"Whale BUY: {whale_buys}x")
        if whale_sells: summary_parts.append(f"Whale SELL: {whale_sells}x")
        if retail_buys: summary_parts.append(f"Sniper BUY: {retail_buys}x")
        if retail_sells: summary_parts.append(f"Sniper DUMP/SELL: {retail_sells}x")
        
        tx_details = ", ".join(summary_parts) if summary_parts else f"{len(txs)} tx"
        is_rug_sec = " 🚨 [DEV REMOVELIQUIDITY / RUGPULL!]" if (withdraw_tick and sec == withdraw_tick["timeSec"]) else ""
        print(f"      • Detik ke-{sec:2d}s : {len(txs):2d} tx -> {tx_details}{is_rug_sec}")
        prev_sec = sec

print("\n" + "="*100)
print("=== BANDINGKAN DENGAN KOIN PEMENANG (WINNER) DI 90 DETIK PERTAMA ===")
print("="*100)

for name, ticks in winners.items():
    if not ticks: continue
    second_map = {}
    for t in ticks:
        sec = t["timeSec"]
        if sec > 90: continue # Cukup 90s pertama
        if sec not in second_map: second_map[sec] = []
        second_map[sec].append(t)
        
    print(f"\n🏆 TOKEN: {name} (90 Detik Pertama: {sum(len(v) for v in second_map.values())} tx)")
    active_seconds = sorted(second_map.keys())
    
    prev_sec = -1
    for sec in active_seconds[:12]: # Tampilkan 12 detik pertama
        if prev_sec != -1 and (sec - prev_sec) > 3:
            print(f"      ⏳ [KEHENINGAN] Selama {sec - prev_sec - 1} detik")
        txs = second_map[sec]
        whale_buys = sum(1 for x in txs if x["role"] == "WHALE" and x["action"] == "BUY")
        whale_sells = sum(1 for x in txs if x["role"] == "WHALE" and x["action"] == "SELL")
        retail_buys = sum(1 for x in txs if x["role"] == "RETAIL" and x["action"] == "BUY")
        retail_sells = sum(1 for x in txs if x["role"] == "RETAIL" and x["action"] == "SELL")
        
        summary_parts = []
        if whale_buys: summary_parts.append(f"Whale BUY: {whale_buys}x")
        if whale_sells: summary_parts.append(f"Whale SELL: {whale_sells}x")
        if retail_buys: summary_parts.append(f"Retail BUY: {retail_buys}x")
        if retail_sells: summary_parts.append(f"Retail SELL: {retail_sells}x")
        tx_details = ", ".join(summary_parts) if summary_parts else f"{len(txs)} tx"
        print(f"      • Detik ke-{sec:2d}s : {len(txs):2d} tx -> {tx_details}")
        prev_sec = sec
