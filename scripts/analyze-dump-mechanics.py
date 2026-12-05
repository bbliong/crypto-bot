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

high_conviction = {mint: evs for mint, evs in tokens.items() if any(e.get("e") == "buy" and float(e.get("qa") or 0) >= 20 for e in evs)}

timings = []

for mint, evs in high_conviction.items():
    evs.sort(key=lambda x: x.get("t", 0))
    first_buy = next((e for e in evs if e.get("e") == "buy"), None)
    if not first_buy: continue
    
    t0 = first_buy.get("t", 0)
    initial_tokens = float(first_buy.get("ba") or 0)
    sym = first_buy.get("bs") or first_buy.get("bn") or mint[:8]
    
    # 1. Cari Puncak Pompa (Peak Price) & Waktunya
    all_prices = [(float(e.get("pu") or 0), e.get("t", 0) - t0, idx) for idx, e in enumerate(evs) if float(e.get("pu") or 0) > 0]
    if not all_prices: continue
    peak_item = max(all_prices, key=lambda x: x[0])
    peak_price = peak_item[0]
    t_peak_sec = peak_item[1]
    peak_idx = peak_item[2]
    
    # 2. Cari Kapan Whale Mulai DUMP
    # Kriteria Dump: 3 consecutive sells ATAU sell >= 25% holding
    t_dump_sec = None
    dump_type = ""
    consecutive_sells = 0
    
    for idx, e in enumerate(evs):
        if idx == 0: continue
        t_sec = e.get("t", 0) - t0
        cur_bal = float(e.get("b") or 0)
        sold_pct = ((initial_tokens - cur_bal) / initial_tokens * 100) if initial_tokens > 0 else 0
        
        if e.get("e") == "sell":
            consecutive_sells += 1
            if consecutive_sells >= 3 and t_dump_sec is None:
                t_dump_sec = t_sec
                dump_type = f"3x Sell Beruntun (Trade #{idx})"
                break
            if sold_pct >= 30.0 and t_dump_sec is None:
                t_dump_sec = t_sec
                dump_type = f"Whale Lepas >30% Barang (Trade #{idx})"
                break
        else:
            consecutive_sells = 0
            
    if t_dump_sec is None:
        post_peak = [x for x in all_prices if x[2] > peak_idx]
        if post_peak:
            lowest_post = min(post_peak, key=lambda x: x[0])
            t_dump_sec = lowest_post[1]
            dump_type = "Drop Pasca-Puncak"
        else:
            t_dump_sec = evs[-1].get("t", 0) - t0
            dump_type = "Akhir Sesi"
            
    dur_total = evs[-1].get("t", 0) - t0
    
    timings.append({
        "symbol": sym,
        "mint": mint,
        "t_peak": t_peak_sec,
        "t_dump": t_dump_sec,
        "dur_total": dur_total,
        "dump_type": dump_type
    })

print(f"Total Token 30 SOL Dianalisis: {len(timings)}\n")
header = f"{'TOKEN':<10} | {'WAKTU PUNCAK POMPA':<20} | {'WAKTU WHALE DUMP':<20} | {'DURASI TOTAL':<15} | {'TIPE DUMP'}"
print(header)
print("="*85)

for tm in timings[:15]:
    sym = tm["symbol"]
    tp = f"Detik ke-{tm['t_peak']} ({tm['t_peak']/60:.1f}m)"
    td = f"Detik ke-{tm['t_dump']} ({tm['t_dump']/60:.1f}m)"
    tt = f"{tm['dur_total']}s ({tm['dur_total']/60:.1f}m)"
    dtype = tm["dump_type"]
    print(f"{sym:<10} | {tp:<20} | {td:<20} | {tt:<15} | {dtype}")

avg_peak = sum(t["t_peak"] for t in timings) / len(timings)
avg_dump = sum(t["t_dump"] for t in timings) / len(timings)
avg_dur = sum(t["dur_total"] for t in timings) / len(timings)

print("="*85)
avg_line = f"{'RATA-RATA':<10} | Detik ke-{avg_peak:.0f} ({avg_peak/60:.1f}m)    | Detik ke-{avg_dump:.0f} ({avg_dump/60:.1f}m)     | {avg_dur:.0f}s ({avg_dur/60:.1f}m)     |"
print(avg_line)
print("="*85)
