import json
import subprocess

cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-08 00:00:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
assert proc.stdout is not None

events_by_mint = {}
for line in proc.stdout:
    if "Raw: " in line:
        try:
            d = json.loads(line[line.index("Raw: ") + 5:].strip())
            m = d.get("a")
            if m:
                if m not in events_by_mint: events_by_mint[m] = []
                events_by_mint[m].append(d)
        except: pass

cases = [
    ("CURVD (Rugpull)", "As7LtfBT"),
    ("BANK (Rugpull)", "BBv5ajTP"),
    ("GTA (Rugpull)", "7m58ZYiQ"),
    ("PERPULATOR (Rug)", "GeqCGpXe"),
    ("RING Gen 1 (Rug)", "CqqW58Cg"),
    ("VIBE Gen 1 (Runner)", "AkSM8h6z"),
    ("VIBE Gen 2 (Runner)", "AsSsfuPL")
]

print("="*120)
print("🔬 ANALISIS SAAT DUMP BESAR: APA PERBEDAAN VIBE VS RUGPULL?")
print("="*120)

for name, mint_pref in cases:
    matched = next((m for m in events_by_mint if m.startswith(mint_pref)), None)
    if not matched: continue
    evs = events_by_mint[matched]
    evs.sort(key=lambda x: (x.get("t", 0), int(x.get("si", 0) or 0)))
    first_buy = next((e for e in evs if e.get("e") == "buy"), None)
    if not first_buy: continue
    t0 = first_buy.get("t", 0)
    whale = first_buy.get("ad")
    init_tok = float(first_buy.get("ba") or 0)
    
    # Cari order dump terbesar (>= 7 SOL)
    giant_sells = [e for e in evs if e.get("e") == "sell" and e.get("ad") == whale and float(e.get("qa") or 0) >= 6.0]
    if not giant_sells: continue
    g = giant_sells[0]
    t_g = g.get("t", 0) - t0
    sol_g = float(g.get("qa") or 0)
    rem_tok = float(g.get("b") or 0)
    rem_pct = (rem_tok / init_tok * 100) if init_tok > 0 else 0
    
    # Berapa SOL sisa yang masih dipegang Whale setelah dump ini?
    # Dan apa yang terjadi setelah dump ini?
    after = [e for e in evs if e.get("t", 0) > g.get("t", 0)]
    whale_buys_after = [e for e in after if e.get("e") == "buy" and e.get("ad") == whale]
    whale_sells_after = [e for e in after if e.get("e") == "sell" and e.get("ad") == whale]
    
    tot_buy_sol = sum(float(e.get("qa") or 0) for e in whale_buys_after)
    tot_sell_sol = sum(float(e.get("qa") or 0) for e in whale_sells_after)
    
    print(f"\n🪙 {name}:")
    print(f"   • Giant Dump: SELL {sol_g:.2f} SOL di +{t_g}s @ ${float(g.get('pu') or 0):.8f}")
    print(f"   • Sisa Token Whale setelah dump: {rem_pct:.1f}%")
    print(f"   • Setelah Dump ini: Whale BUY {len(whale_buys_after)}x ({tot_buy_sol:.2f} SOL) vs SELL {len(whale_sells_after)}x ({tot_sell_sol:.2f} SOL)")
    print(f"   • Lifespan Total: {evs[-1].get('t', 0) - t0} detik")
