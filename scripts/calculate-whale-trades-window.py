import subprocess
import re
from datetime import datetime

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

mint_dict = {t["mint"][:8]: t for t in tokens}
for t in tokens:
    t["trades"] = []

cmd = ["journalctl", "--user", "-u", "crypto-bot-wallet-follower.service", "--since", "2026-11-19 09:00:00", "--no-pager"]
proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, text=True, errors="ignore")

current_time = None
current_act = None
current_mint_pfx = None
current_usd = None

for line in proc.stdout:
    # check date
    m_time = re.search(r"Nov 19 (\d+:\d+:\d+)", line)
    if m_time:
        current_time = m_time.group(1)
        
    # check TARGET ACTIVITY line
    if "[TARGET ACTIVITY]" in line:
        # e.g. [TARGET ACTIVITY] BUY BUNC (3fBNwC7h...) | Tag: FIRST_BUY
        for pfx in mint_dict:
            if pfx in line:
                current_mint_pfx = pfx
                if "BUY" in line:
                    current_act = "BUY"
                elif "SELL" in line:
                    current_act = "SELL"
                break
                
    # check Target USD line
    if "Target USD:" in line and current_mint_pfx:
        m_usd = re.search(r"Target USD:\s*\$([0-9\.]+)\s*\|\s*Price:\s*\$([0-9\.e\-]+)", line)
        if m_usd:
            usd = float(m_usd.group(1))
            price = float(m_usd.group(2))
            dt = datetime.strptime(f"Nov 19 {current_time}", "Nov 19 %H:%M:%S")
            mint_dict[current_mint_pfx]["trades"].append({
                "dt": dt,
                "time_str": current_time,
                "act": current_act,
                "usd": usd,
                "price": price
            })
            current_mint_pfx = None
            current_act = None

proc.wait()

results = []
for t in tokens:
    trades = t["trades"]
    if not trades:
        results.append({
            "sym": t["sym"], "gen": t["gen"], "time": t["time"],
            "b15": 0, "s15": 0, "usd_s15": 0.0,
            "b30": 0, "s30": 0, "usd_s30": 0.0,
            "total_trades": 0, "first_p": t["first"], "ath": t["first"]
        })
        continue
        
    t0 = trades[0]["dt"]
    b15, s15, usd_s15, usd_b15 = 0, 0, 0.0, 0.0
    b30, s30, usd_s30, usd_b30 = 0, 0, 0.0, 0.0
    
    # We inspect trades AFTER first buy
    for tr in trades[1:]:
        delta = (tr["dt"] - t0).total_seconds()
        if 0 <= delta <= 15:
            if tr["act"] == "BUY":
                b15 += 1
                usd_b15 += tr["usd"]
            else:
                s15 += 1
                usd_s15 += tr["usd"]
                
        if 0 <= delta <= 30:
            if tr["act"] == "BUY":
                b30 += 1
                usd_b30 += tr["usd"]
            else:
                s30 += 1
                usd_s30 += tr["usd"]
                
    ath = max([tr["price"] for tr in trades])
    post_whale_p = trades[1]["price"] if len(trades) > 1 else trades[0]["price"]
    results.append({
        "sym": t["sym"],
        "gen": t["gen"],
        "time": t["time"],
        "post_whale_p": post_whale_p,
        "b15": b15,
        "s15": s15,
        "usd_s15": usd_s15,
        "b30": b30,
        "s30": s30,
        "usd_s30": usd_s30,
        "total_trades": len(trades),
        "ath": ath,
        "gain_ath": ((ath - post_whale_p) / post_whale_p) * 100 if post_whale_p > 0 else 0
    })

print("="*125)
print(f"{'Token & Gen':<14} | {'Jam WIB':<9} | {'Harga Pasca-Whale':<17} | {'Detik 0-15s Whale Activity':<26} | {'Detik 0-30s Whale Activity':<28} | {'ATH & Gain Pasca':<20}")
print("="*125)
for r in results:
    w15 = f"{r['b15']}B / {r['s15']}S (${r['usd_s15']:.0f} dump)" if r['s15'] > 0 else f"{r['b15']}B / 0S (HOLD 100%)"
    w30 = f"{r['b30']}B / {r['s30']}S (${r['usd_s30']:.0f} dump)" if r['s30'] > 0 else f"{r['b30']}B / 0S (HOLD 100%)"
    print(f"{r['sym']+' G'+str(r['gen']):<14} | {r['time']:<9} | ${r['post_whale_p']:.8f}       | {w15:<26} | {w30:<28} | ${r['ath']:.6f} (+{r['gain_ath']:.1f}%)")
