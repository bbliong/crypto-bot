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

print(f"Total GMGN WS events: {len(events)}")

tokens_by_mint = {}
for e in events:
    mint = e.get("a")
    if not mint: continue
    if mint not in tokens_by_mint: tokens_by_mint[mint] = []
    tokens_by_mint[mint].append(e)

# Target winners
target_mints = [
    {"name": "BTC (Gen 1)", "mint": "FUr5mtyC"},
    {"name": "BTC (Gen 2)", "mint": "FKNUUwT5"},
    {"name": "STOKE", "mint": "Es3DeJ3B"},
    {"name": "NVIDIH", "mint": "BxuQDpS3"},
    {"name": "PUSSY", "mint": "4viip4K7"},
    {"name": "S&P500 (Gen 2)", "mint": "4d9vyC8y"},
    {"name": "Trademark (Gen 4)", "mint": "PEY1xp5F"},
    {"name": "AI (Gen 1)", "mint": "DGzftTVE"},
    {"name": "QUINN (Gen 1)", "mint": "GxYLVUNa"},
    {"name": "QUINN (Gen 2)", "mint": "6Yu2NyeD"}
]

for tm in target_mints:
    matched_mint = next((m for m in tokens_by_mint if m.startswith(tm["mint"])), None)
    if not matched_mint:
        print(f"Token {tm['name']} not found in GMGN events")
        continue
    evs = tokens_by_mint[matched_mint]
    evs.sort(key=lambda x: x.get("t", 0))
    first = next((e for e in evs if e.get("e") == "buy"), None)
    if not first: continue
    t0 = first.get("t", 0)
    p0 = float(first.get("pu") or 0)
    
    # Cari Peak Price
    peak_ev = max(evs, key=lambda x: float(x.get("pu") or 0))
    peak_p = float(peak_ev.get("pu") or 0)
    peak_t = peak_ev.get("t", 0) - t0
    peak_gain = ((peak_p - p0) / p0) * 100
    
    # Hitung kapan Whale mulai sell besar / dump
    # Kumpulkan seluruh sell Whale
    sells = [e for e in evs if e.get("e") == "sell"]
    buys = [e for e in evs if e.get("e") == "buy"]
    
    # Cek total saldo awal whale vs akhir
    first_holding = float(first.get("ba") or 0) + float(first.get("b") or 0)
    last_ev = evs[-1]
    final_holding = float(last_ev.get("b") or 0)
    whale_dump_pct = ((first_holding - final_holding) / first_holding * 100) if first_holding > 0 else 0
    
    # Cek transaksi-transaksi di sekitar Peak Price (60s sebelum dan sesudah peak)
    near_peak = [e for e in evs if abs(e.get("t", 0) - (t0 + peak_t)) <= 60]
    
    # Cari kapan "The Big Dump" (penurunan tajam >= 30% dari peak)
    post_peak = [e for e in evs if (e.get("t", 0) - t0) >= peak_t]
    dump_ev = next((e for e in post_peak if float(e.get("pu") or 0) <= peak_p * 0.7), None)
    dump_t = (dump_ev.get("t", 0) - t0) if dump_ev else (evs[-1].get("t", 0) - t0)
    
    total_dur = evs[-1].get("t", 0) - t0
    
    print(f"\n🪙 {tm['name']:<18} | Durasi Hidup: {total_dur//60}m {total_dur%60}s ({total_dur}s)")
    print(f"   • Entry Whale   : ${p0:.8f} (Detik 0)")
    print(f"   • Puncak (Peak) : ${peak_p:.8f} (+{peak_gain:.1f}%) di menit {peak_t//60}:{peak_t%60:02d} ({peak_t}s)")
    print(f"   • Terjadinya Dump: di menit {dump_t//60}:{dump_t%60:02d} ({dump_t}s) -> Jarak dari peak: {dump_t - peak_t}s")
    print(f"   • Total Trades  : {len(buys)} Buys | {len(sells)} Sells | Whale jual {whale_dump_pct:.1f}% saldonya")
