import subprocess
import re

tokens = [
  {"sym": "MAGACITY", "gen": 1, "mint": "7oUGBHDa55r9PJvbVXe9WLxWsD6Jsnp3eKiZDD5nrhto", "first": 0.000038839, "time": "09:23 WIB"},
  {"sym": "BUNC", "gen": 1, "mint": "Eh4DsZkFrStNCaAhjNrxr32m98UHRVSs8JuRVUdJB4f3", "first": 0.000038586, "time": "10:00 WIB"},
  {"sym": "BUNC", "gen": 2, "mint": "MjgVoxDE7oaLumRGJLdJyoZuiBNNqTKVqg2zJLAWuAD", "first": 0.000038586, "time": "10:06 WIB"},
  {"sym": "BUNC", "gen": 3, "mint": "2r5wyHcySY6WioWDgf3Z7eUBdbcCmXaWyQGs1PZ8Sh9m", "first": 0.000038533, "time": "10:10 WIB"},
  {"sym": "BUNC", "gen": 4, "mint": "4tmrZ1d1nhya2DDifLqdBruwWDDptHFoHrzVTV7vMvzw", "first": 0.000038776, "time": "10:24 WIB"},
  {"sym": "BUNC", "gen": 5, "mint": "3fBNwC7h5HLyFn4M2BuKN9MuRBA7NJTxrs54Qfh3CKrJ", "first": 0.000038903, "time": "10:37 WIB"},
  {"sym": "BNC", "gen": 1, "mint": "GJMgrhf3sD9EARFJZE6Qo7Sx8ccuAeGg8gdRRR1tgDhd", "first": 0.000039304, "time": "11:27 WIB"},
  {"sym": "BNC", "gen": 2, "mint": "2yxx3sXJ8ysDYt5DHnoFx8Kd4JHDbBv3kHBRtuWgJw7R", "first": 0.000039320, "time": "11:29 WIB"},
  {"sym": "FNDR", "gen": 2, "mint": "A12sHPTPsWyoS8T8YcB9GFd9MBMjCyDNJBZxnDR9nu9F", "first": 0.000039436, "time": "11:49 WIB"},
  {"sym": "FNDR", "gen": 3, "mint": "8dYX6KH3w5XQNr7QMrniyAidYC6KbDngtrfTf9xmM7Ku", "first": 0.000039409, "time": "11:50 WIB"},
  {"sym": "FNDR", "gen": 4, "mint": "7zJiamKzQrCn4ppxemd5y2PCtQhk4AGg5ooxo7Mao9K8", "first": 0.000039367, "time": "11:51 WIB"},
  {"sym": "After", "gen": 1, "mint": "2DB5nABzuCnh55ojBRdt1izFhpRgARaJh4vJpLMwEFxu", "first": 0.000039372, "time": "12:03 WIB"},
  {"sym": "After", "gen": 2, "mint": "E7Yc11UEmLr7sXf9khsjvSpB7qJy1vq2AJXQVmfywVay", "first": 0.000039351, "time": "12:17 WIB"}
]

mint_map = {item["mint"][:8]: item for item in tokens}
for item in tokens:
    item["prices"] = []
    item["surges"] = []

cmd = ["journalctl", "--user", "-u", "crypto-bot-wallet-follower.service", "--since", "2026-11-19 09:00:00", "--no-pager"]
proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, text=True, errors="ignore")

active_prefix = None

for line in proc.stdout:
    # check for surge logs
    if "melompat terlalu tinggi" in line:
        for prefix in mint_map:
            if prefix in line:
                m = re.search(r"\+([0-9\.]+)%", line)
                if m:
                    mint_map[prefix]["surges"].append(float(m.group(1)))
    
    if "SOL PRICE" in line:
        continue

    # check TARGET ACTIVITY or DOM TABLE lines
    for prefix in mint_map:
        if prefix in line:
            active_prefix = prefix
            break
            
    if "Price:" in line and active_prefix and "Live SOL Price" not in line:
        m = re.search(r"Price:\s*\$([0-9\.e\-]+)", line)
        if m:
            try:
                p = float(m.group(1))
                if 0 < p < 1.0: # Token price is always small < 1.0 USD
                    mint_map[active_prefix]["prices"].append(p)
            except:
                pass

proc.wait()

print("="*90)
print("ANALISIS LENGKAP SEMUA TOKEN WHALE (19 NOV 00:00 s/d 13:56 WIB)")
print("="*90)

for item in tokens:
    p_list = item["prices"]
    first = item["first"]
    max_p = max(p_list) if p_list else first
    min_p = min(p_list) if p_list else first
    ath_gain = ((max_p - first) / first) * 100 if first > 0 else 0
    surges = item["surges"]
    s15 = max(surges) if surges else 0
    
    status = "PUMP & DUMP CEPAT" if (ath_gain > 50 or s15 > 50) else ("FLAT / LANGSUNG DUMP" if ath_gain < 15 else "MODERATE PUMP")
    print(f"\n🪙 Token {item['sym']} (Gen {item['gen']}) — {item['time']} | Mint: {item['mint'][:8]}...")
    print(f"   Harga Entry Whale : ${first:.8f}")
    if s15 > 0:
        print(f"   Surge di Detik 15 : +{s15:.1f}%")
    else:
        print(f"   Surge di Detik 15 : Flat / tidak ada lonjakan (> +5%)")
    print(f"   Harga Puncak (ATH): ${max_p:.8f} (Max Gain dari First Buy: +{ath_gain:.1f}%)")
    print(f"   Harga Terendah    : ${min_p:.8f}")
    print(f"   Aktivitas Whale   : {len(p_list)} transaksi dieksekusi")
    print(f"   Pola              : {status}")
