import json, subprocess

cmd = "journalctl --user-unit=crypto-bot-wallet-follower.service --since=\"2026-11-08 00:00:00\" --grep=\"GMGN WS RAW ITEM\" --no-pager"
p = subprocess.Popen(cmd, shell=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

events = []
for line in p.stdout:
    if "Raw: " in line:
        try:
            raw_json = line[line.index("Raw: ") + 5:].strip()
            data = json.loads(raw_json)
            events.append(data)
        except:
            pass

tokens = {}
for e in events:
    mint = e.get("a")
    if not mint: continue
    if mint not in tokens: tokens[mint] = []
    tokens[mint].append(e)

print(f"Total Token Unik Termonitor: {len(tokens)}")

categorized = {"micro": [], "mid": [], "high": []}

for mint, evs in tokens.items():
    evs.sort(key=lambda x: x.get("t", 0))
    first_buy = next((e for e in evs if e.get("e") == "buy"), None)
    if not first_buy: continue
    
    sol_in = float(first_buy.get("qa") or 0)
    usd_in = float(first_buy.get("au") or 0)
    sym = first_buy.get("bs") or first_buy.get("bn") or mint[:8]
    
    buys = [e for e in evs if e.get("e") == "buy"]
    sells = [e for e in evs if e.get("e") == "sell"]
    total_trades = len(evs)
    
    t0 = first_buy.get("t", 0)
    t_end = evs[-1].get("t", 0)
    duration_sec = t_end - t0
    
    pingpong_pairs = 0
    for i in range(len(evs) - 1):
        if evs[i].get("e") == "sell" and evs[i+1].get("e") == "buy":
            pingpong_pairs += 1
            
    info = {
        "mint": mint,
        "symbol": sym,
        "sol_in": sol_in,
        "usd_in": usd_in,
        "total_trades": total_trades,
        "buys": len(buys),
        "sells": len(sells),
        "pingpong_pairs": pingpong_pairs,
        "duration_sec": duration_sec
    }
    
    if sol_in < 3.0 or usd_in < 270:
        categorized["micro"].append(info)
    elif sol_in < 20.0 or usd_in < 1800:
        categorized["mid"].append(info)
    else:
        categorized["high"].append(info)

n_micro = len(categorized["micro"])
n_mid = len(categorized["mid"])
n_high = len(categorized["high"])

print(f"Kategori Micro (< 3 SOL)       : {n_micro} token")
print(f"Kategori Mid (3 - 19.9 SOL)     : {n_mid} token")
print(f"Kategori High (>= 20 SOL / 30S) : {n_high} token")

print("\n" + "="*85)
print("=== DETAIL TOKEN DI BAWAH 30 SOL (KATEGORI MICRO & MID) ===")
print("="*85)

sub_30 = categorized["micro"] + categorized["mid"]
sub_30.sort(key=lambda x: x["sol_in"], reverse=True)

for item in sub_30:
    sym = item["symbol"]
    s_in = item["sol_in"]
    u_in = item["usd_in"]
    tt = item["total_trades"]
    b = item["buys"]
    s = item["sells"]
    pp = item["pingpong_pairs"]
    dur = item["duration_sec"]
    print(f"Token {sym:<10} | Modal Awal: {s_in:5.2f} SOL (${u_in:6.1f}) | Total Trades: {tt:3d} (B:{b:<2d}/S:{s:<2d}) | Pasang Ping-Pong: {pp:2d} | Durasi: {dur:4d}s ({dur/60:4.1f}m)")
