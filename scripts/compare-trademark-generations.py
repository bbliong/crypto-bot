import json, subprocess

# Cek detail pool transaksi pada token-token yang mati (34s, 24s, 65s, 96s, 108s, 113s) vs yang menang (1174s, 1465s, 2464s, 2554s)
with open("data/deepdive_s13_90s_analysis.json") as f:
    tokens = json.load(f)

# Mari periksa koin Trademark Gen 1, 2, 3, 4 secara detail
trademark_tokens = [t for t in tokens if t["symbol"] == "Trademark"]

cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-09 07:30:00", "--until=2026-11-09 07:45:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

events = []
for line in res.stdout.split("\n"):
    if "Raw: " in line:
        try:
            d = json.loads(line[line.index("Raw: ") + 5:].strip())
            events.append(d)
        except: pass

print("="*90)
print("=== PERBANDINGAN TICK-BY-TICK 4 GENERASI TRADEMARK ===")
print("="*90)

for idx, tm in enumerate(trademark_tokens):
    mint = tm["mint"]
    evs = [e for e in events if e.get("a") == mint]
    evs.sort(key=lambda x: x.get("t", 0))
    t0 = evs[0].get("t", 0) if evs else 0
    dur = evs[-1].get("t", 0) - t0 if evs else 0
    
    first_buy = evs[0] if evs else {}
    init_tokens = float(first_buy.get("ba") or 0)
    
    # Hitung total volume buy dan sell Whale
    whale_buys = [e for e in evs if e.get("e") == "buy"]
    whale_sells = [e for e in evs if e.get("e") == "sell"]
    
    tot_buy_sol = sum(float(e.get("qa") or 0) for e in whale_buys)
    tot_sell_sol = sum(float(e.get("qa") or 0) for e in whale_sells)
    
    # Cek kapan whale mulai dump (saldo koin turun drastis)
    end_bal = float(evs[-1].get("b") or 0)
    retention_pct = (end_bal / init_tokens * 100) if init_tokens > 0 else 0
    
    print(f"\n🏷️ TRADEMARK GEN {idx+1} (Mint: {mint[:8]}... | Pool: {first_buy.get('pa','')[:8]}...):")
    print(f"   Umur Kolam         : {dur} detik ({dur/60:.1f} menit)")
    print(f"   Total Transaksi    : {len(evs)} tx (Whale Buy: {len(whale_buys)}x, Sell: {len(whale_sells)}x)")
    print(f"   Volume Perputaran  : Beli {tot_buy_sol:.2f} SOL | Jual {tot_sell_sol:.2f} SOL (Net: {tot_buy_sol-tot_sell_sol:+.2f} SOL)")
    print(f"   Sisa Saldo Akhir   : {end_bal/1e6:.2f}M token ({retention_pct:.1f}% dari modal awal {init_tokens/1e6:.1f}M)")
    print(f"   Rentang Harga MCap : ${float(evs[0].get('pu') or 0)*1e6:.1f}k -> ${float(evs[-1].get('pu') or 0)*1e6:.1f}k")
    
    # Tampilkan 3 transaksi terakhir sebelum kolam mati
    print("   3 Transaksi Terakhir Sebelum Mati:")
    for e in evs[-3:]:
        t_sec = e.get("t", 0) - t0
        print(f"     -> Detik ke-{t_sec:2d} | {e.get('e').upper()} | {float(e.get('qa') or 0):.2f} SOL (${float(e.get('au') or 0):.1f}) | Sisa: {float(e.get('b') or 0)/1e6:.2f}M")
