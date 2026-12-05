import json, subprocess, re

cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-09 00:00:00", "--no-pager"]
res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

with open("data/s13_overnight_tokens.json") as f:
    token_list = json.load(f)

# Buat map mint -> symbol & t0
token_info = {}
for t in token_list:
    token_info[t["mint"]] = {
        "symbol": t["symbol"],
        "t0": t["first_time"],
        "pair": t["pair"],
        "price_history": []
    }

# Parse lines
# Format: Nov 09 HH:MM:SS server node[PID]: ...
# Pola harga:
# 1. Price: $0.00003829
# 2. [token_stat] p: "0.000058"
# 3. Target USD: $... | Price: $...
# 4. disinkronkan ke harga swap AMM riil: $...

for line in res.stdout.split("\n"):
    # Cek apakah line mengandung salah satu mint
    for mint, info in token_info.items():
        if mint in line or (info["symbol"] in line and ("Price" in line or "Harga" in line or "pu" in line)):
            # Coba ekstrak harga dan timestamp
            # Ambil timestamp dari log atau raw
            p_match = re.search(r'Price:\s*\$?([0-9\.]+)', line)
            if not p_match:
                p_match = re.search(r'"pu":\s*"([0-9\.]+)"', line)
            if not p_match:
                p_match = re.search(r'riil:\s*\$([0-9\.]+)', line)
            if not p_match:
                p_match = re.search(r'Harga Out:\s*\$([0-9\.]+)', line)
            if not p_match:
                p_match = re.search(r'Harga AMM ke-2:\s*\$([0-9\.]+)', line)
                
            if p_match:
                try:
                    price = float(p_match.group(1))
                    # Ambil waktu log (Nov 09 HH:MM:SS)
                    time_match = re.search(r'Nov 09 (\d{2}):(\d{2}):(\d{2})', line)
                    if time_match and price > 0:
                        hh, mm, ss = map(int, time_match.groups())
                        # Konversi ke epoch detik hari ini (UTC+7)
                        # 00:00:00 WIB hari ini = 1794158400 approx
                        # Lebih mudah hitung selisih detik dari jam-menit-detik
                        tot_sec = hh * 3600 + mm * 60 + ss
                        info["price_history"].append({"tot_sec": tot_sec, "price": price, "line": line[:100]})
                except:
                    pass

print("=== HASIL EKSTRAKSI HARGA TIAP TOKEN ===")
for mint, info in token_info.items():
    sym = info["symbol"]
    hist = info["price_history"]
    if not hist:
        print(f"Token {sym:<12} [{mint[:8]}...]: No price history parsed")
        continue
    # Urutkan berdasarkan waktu
    hist.sort(key=lambda x: x["tot_sec"])
    t0_sec = hist[0]["tot_sec"]
    p0 = hist[0]["price"]
    
    # Ambil harga pada t0+5 dan t0+10
    prices_at_5 = [h["price"] for h in hist if 0 <= (h["tot_sec"] - t0_sec) <= 5]
    p_5s = prices_at_5[-1] if prices_at_5 else p0
    roi_5s = ((p_5s - p0) / p0) * 100
    
    prices_at_10 = [h["price"] for h in hist if 0 <= (h["tot_sec"] - t0_sec) <= 10]
    p_10s = prices_at_10[-1] if prices_at_10 else p_5s
    roi_10s = ((p_10s - p0) / p0) * 100
    
    print(f"Token {sym:<12} [{mint[:8]}...] | t0={t0_sec} | p0=${p0:.8f} | p5s=${p_5s:.8f} ({roi_5s:+6.1f}%) | p10s=${p_10s:.8f} ({roi_10s:+6.1f}%) | Entries: {len(hist)}")
