import json, subprocess

# Ambil log GMGN WS RAW ITEM dari jam 00:00 WIB hari ini (Nov 9, 2026)
cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-09 00:00:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

events = []
for line in res.stdout.split("\n"):
    if "Raw: " in line:
        try:
            raw_json = line[line.index("Raw: ") + 5:].strip()
            data = json.loads(raw_json)
            events.append(data)
        except:
            pass

print(f"Total GMGN Raw Events sejak jam 00:00 WIB: {len(events)}")

# Group by Mint
tokens_by_mint = {}
for e in events:
    mint = e.get("a")
    if not mint: continue
    if mint not in tokens_by_mint:
        tokens_by_mint[mint] = []
    tokens_by_mint[mint].append(e)

# 11 Token Target S13 semalam
# Cari token yang first buy >= 20 SOL
high_conviction = {}
for mint, ev_list in tokens_by_mint.items():
    ev_list.sort(key=lambda x: x.get("t", 0))
    first_buy = next((e for e in ev_list if e.get("e") == "buy"), None)
    if first_buy and (float(first_buy.get("qa") or 0) >= 20 or float(first_buy.get("au") or 0) >= 1800):
        sym = first_buy.get("bs") or first_buy.get("bn") or mint[:8]
        high_conviction[mint] = {
            "mint": mint,
            "symbol": sym,
            "events": ev_list,
            "first_time": first_buy.get("t", 0),
            "pair": first_buy.get("pa", ""),
            "trades": len(ev_list)
        }

# Urutkan secara kronologis berdasarkan waktu kemunculan
sorted_tokens = sorted(high_conviction.values(), key=lambda x: x["first_time"])

print(f"Ditemukan {len(sorted_tokens)} token High Conviction (30 SOL) sejak 00:00 WIB:\n")
for idx, t in enumerate(sorted_tokens):
    t_sec = t["first_time"]
    t_str = f"{(t_sec % 86400 // 3600 + 7) % 24:02d}:{(t_sec % 3600) // 60:02d}:{t_sec % 60:02d} WIB"
    dur = t["events"][-1].get("t", 0) - t_sec
    print(f"{idx+1:2d}. {t['symbol']:<10} | Mint: {t['mint'][:16]}... | Pool: {t['pair'][:16]}... | Jam: {t_str} | Durasi: {dur:4d}s ({dur/60:4.1f}m) | Trades: {t['trades']:3d}")

# Simpan list ke file temporary untuk dianalisis lebih lanjut
with open("data/s13_overnight_tokens.json", "w") as f:
    json.dump([{k: v for k, v in t.items() if k != "events"} for t in sorted_tokens], f, indent=2)
