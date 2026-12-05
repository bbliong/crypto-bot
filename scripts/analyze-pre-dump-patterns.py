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
    {"name": "Trademark Gen 4", "mint": "PEY1xp5F"},
    {"name": "AI Gen 1", "mint": "DGzftTVE"},
    {"name": "NVIDIH", "mint": "BxuQDpS3"},
    {"name": "STOKE", "mint": "Es3DeJ3B"},
    {"name": "PUSSY", "mint": "4viip4K7"},
    {"name": "S&P500 Gen 2", "mint": "4d9vyC8y"}
]

print("=== POLA SEBELUM DUMP PADA KOIN PEMENANG ===\n")

for w in winners:
    matched = next((m for m in tokens_by_mint if m.startswith(w["mint"])), None)
    if not matched: continue
    evs = tokens_by_mint[matched]
    evs.sort(key=lambda x: x.get("t", 0))
    t0 = evs[0].get("t", 0)
    
    # Cari Peak
    peak_idx = 0
    max_p = 0
    for idx, e in enumerate(evs):
        p = float(e.get("pu") or 0)
        if p > max_p:
            max_p = p
            peak_idx = idx
            
    peak_ev = evs[peak_idx]
    peak_t = peak_ev.get("t", 0) - t0
    
    # Periksa 5 transaksi sebelum peak dan 5 transaksi setelah peak
    pre_peak = evs[max(0, peak_idx - 5):peak_idx]
    post_peak = evs[peak_idx:min(len(evs), peak_idx + 8)]
    
    # Hitung rasio sell vs buy sebelum peak vs setelah peak
    pre_sells = sum(1 for e in pre_peak if e.get("e") == "sell")
    pre_buys = sum(1 for e in pre_peak if e.get("e") == "buy")
    
    post_sells = sum(1 for e in post_peak if e.get("e") == "sell")
    post_buys = sum(1 for e in post_peak if e.get("e") == "buy")
    
    # Cek rata-rata ukuran sell whale setelah peak
    post_sell_sols = [float(e.get("qa") or 0) for e in post_peak if e.get("e") == "sell"]
    avg_post_sell_sol = (sum(post_sell_sols) / len(post_sell_sols)) if post_sell_sols else 0
    
    print(f"🪙 {w['name']:<18} | Peak: ${max_p:.8f} di detik {peak_t}s ({peak_t//60}:{peak_t%60:02d}m)")
    print(f"   • Sebelum Peak (5 tx): {pre_buys} Buys | {pre_sells} Sells (Whale giat pompa)")
    print(f"   • Setelah Peak (8 tx): {post_buys} Buys | {post_sells} Sells (Whale beralih jualan!)")
    print(f"   • Rata-rata Sell Whale pasca peak: {avg_post_sell_sol:.2f} SOL per transaksi")
    
    # Tampilkan sequence post-peak
    seq = " -> ".join([f"{e.get('e').upper()}({float(e.get('qa') or 0):.1f}S)" for e in post_peak[:6]])
    print(f"   • Urutan Aksi Pasca Peak: {seq}\n")
