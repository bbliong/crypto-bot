import json

with open("data/s13_overnight_tokens.json") as f:
    tokens = json.load(f)

import subprocess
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

# Kita periksa detail tick-by-tick Whale pada Trademark Gen 4 (PEY1xp5F), AI Gen 1 (DGzftTVE), dan NVIDIH (BxuQDpS3)
cases = [
    {"name": "Trademark Gen 4", "prefix": "PEY1xp5F", "withdrawSec": 1177},
    {"name": "AI Gen 1", "prefix": "DGzftTVE", "withdrawSec": 585},
    {"name": "NVIDIH", "prefix": "BxuQDpS3", "withdrawSec": 857}
]

print("=== FORENSIK POLA WHALE & DEV SAAT MENUJU DUMP & KEMATIAN KOLAM ===")

for c in cases:
    mint = next((m for m in tokens_by_mint if m.startswith(c["prefix"])), None)
    if not mint: continue
    evs = tokens_by_mint[mint]
    evs.sort(key=lambda x: x.get("t", 0))
    t0 = evs[0].get("t", 0)
    
    peak_ev = max(evs, key=lambda x: float(x.get("pu") or 0))
    peak_p = float(peak_ev.get("pu") or 0)
    peak_sec = peak_ev.get("t", 0) - t0
    
    print(f"\n🪙 {c['name']} (Puncak di detik {peak_sec}s | Dev Withdraw di detik {c['withdrawSec']}s):")
    print(f"   Harga Masuk : ${float(evs[0].get('pu')):.8f}")
    print(f"   Harga Puncak: ${peak_p:.8f} (Menit {peak_sec//60}:{peak_sec%60:02d})")
    
    # Ambil transaksi Whale dalam rentang [peak_sec - 60s] s/d [c['withdrawSec']]
    focus_evs = [e for e in evs if (peak_sec - 30) <= (e.get("t", 0) - t0) <= c["withdrawSec"]]
    
    print("   -> Kronologi Transaksi Whale di Area Puncak Menuju Dump:")
    consec_sells = 0
    for e in focus_evs:
        age = e.get("t", 0) - t0
        act = e.get("e").upper()
        p = float(e.get("pu") or 0)
        sol = float(e.get("qa") or 0)
        holding = float(e.get("b") or 0)
        rem_pct = float(e.get("bu") or 0) # ratio / remaining
        
        if act == "SELL":
            consec_sells += 1
            is_dump = " 🚨 [START OF DUMP!]" if consec_sells >= 3 else ""
            print(f"      • Detik {age:4d}s ({age//60}:{age%60:02d}m): SELL {sol:5.2f} SOL | Price: ${p:.8f} | Sisa Koin: {holding/1e6:5.1f}M (Sell Streak: {consec_sells}x){is_dump}")
        else:
            consec_sells = 0
            print(f"      • Detik {age:4d}s ({age//60}:{age%60:02d}m): BUY  {sol:5.2f} SOL | Price: ${p:.8f} | Sisa Koin: {holding/1e6:5.1f}M")
            
    print(f"   -> 🏁 Akhir Kolam di Detik {c['withdrawSec']}s ({c['withdrawSec']//60}:{c['withdrawSec']%60:02d}m): Dev Memanggil `Withdraw/RemoveLiquidity` Menarik Seluruh Kas!")
