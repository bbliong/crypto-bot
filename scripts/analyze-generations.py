import json, subprocess

cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-08 00:00:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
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

tokens = {}
for e in events:
    mint = e.get("a")
    if not mint: continue
    if mint not in tokens: tokens[mint] = []
    tokens[mint].append(e)

high_conviction = {}
for mint, evs in tokens.items():
    evs.sort(key=lambda x: x.get("t", 0))
    first_buy = next((e for e in evs if e.get("e") == "buy"), None)
    if first_buy and (float(first_buy.get("qa") or 0) >= 20 or float(first_buy.get("au") or 0) >= 1800):
        sym = first_buy.get("bs") or first_buy.get("bn") or mint[:8]
        high_conviction[mint] = {
            "mint": mint,
            "symbol": sym,
            "events": evs,
            "first_time": first_buy.get("t", 0),
            "trades": len(evs),
            "duration": evs[-1].get("t", 0) - first_buy.get("t", 0)
        }

symbol_groups = {}
for mint, info in high_conviction.items():
    sym = info["symbol"]
    if sym not in symbol_groups:
        symbol_groups[sym] = []
    symbol_groups[sym].append(info)

print("="*90)
print(f"{'SIMBOL KOIN':<12} | {'TOTAL GEN':<10} | {'RINCIAN GENERASI & WAKTU EKSEKUSI'}")
print("="*90)

sorted_symbols = sorted(symbol_groups.items(), key=lambda x: len(x[1]), reverse=True)

for sym, mint_list in sorted_symbols:
    mint_list.sort(key=lambda x: x["first_time"])
    gen_count = len(mint_list)
    print(f"\n🪙 {sym:<10} : Total {gen_count} Generasi/Pool")
    for idx, m in enumerate(mint_list):
        dur = m["duration"]
        tr = m["trades"]
        t = m["first_time"]
        t_str = f"{(t % 86400 // 3600 + 7) % 24:02d}:{(t % 3600) // 60:02d}:{t % 60:02d}"
        status = "🟢 MAIN POOL (Panjang)" if dur >= 300 else ("🟡 SEDANG" if dur >= 60 else "🔴 BAIT/RUG (Singkat)")
        print(f"   -> Gen {idx+1} | Jam {t_str} WIB | Mint: {m['mint'][:8]}... | Durasi: {dur:4d}s ({dur/60:4.1f}m) | Trades: {tr:3d} | {status}")

print("\n" + "="*90)
print("=== STATISTIK DISTRIBUSI GENERASI KOIN 30 SOL ===")
print("="*90)
gen_counts = [len(v) for v in symbol_groups.values()]
print(f"Total Simbol Koin Berbeda     : {len(symbol_groups)} nama koin")
print(f"Total Kolam/Mint Dibuat       : {sum(gen_counts)} kolam")
print(f"Koin dengan 1 Generasi Saja   : {gen_counts.count(1)} koin ({gen_counts.count(1)/len(gen_counts)*100:.1f}%)")
print(f"Koin dengan 2 Generasi        : {gen_counts.count(2)} koin ({gen_counts.count(2)/len(gen_counts)*100:.1f}%)")
print(f"Koin dengan 3 Generasi        : {gen_counts.count(3)} koin ({gen_counts.count(3)/len(gen_counts)*100:.1f}%)")
print(f"Koin dengan 4+ Generasi       : {sum(1 for c in gen_counts if c >= 4)} koin ({sum(1 for c in gen_counts if c >= 4)/len(gen_counts)*100:.1f}%)")
print(f"Rekor Generasi Terbanyak      : {max(gen_counts)} generasi")
