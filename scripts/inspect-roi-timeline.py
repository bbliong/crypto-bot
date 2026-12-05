import json

with open("data/tick_by_tick_overnight_comparison.json") as f:
    data = json.load(f)

rugs = data["rugpullData"]
winners = data["winnerData"]

# Pada data/tick_by_tick_overnight_comparison.json, kita punya ticks dengan delta SOL.
# Tapi mari kita lihat harga pu dari GMGN WS RAW ITEM untuk setiap token.
# Mari kita kumpulkan seluruh event GMGN WS untuk setiap token dan petakan harga di detik 0, 5, 10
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

# Mari kita lihat koin-koin rugpull:
# 1. Trademark Gen 1 (mkY4ZSuH... / mint 3J5CAHt7...)
# 2. Trademark Gen 2 (8GJUAcib... / mint D43Sn8ye...)
# 3. S&P500 Gen 1 (6NvFkHyo... / mint 6KgghXcN...)
# 4. Trademark Gen 3 (7FyYzXMT... / mint GVjwMM3d...)
# 5. AI Gen 2 (J8XAT196... / mint A6Z9VggH...)
# 6. CULPER Gen 1 (4XH3NYna... / mint F34sSRVs...)

# Dan koin-koin Winner:
# 1. BTC Gen 1
# 2. BTC Gen 2
# 3. STOKE
# 4. NVIDIH
# 5. PUSSY
# 6. S&P500 Gen 2
# 7. Trademark Gen 4
# 8. AI Gen 1
# 9. QUINN Gen 1
# 10. QUINN Gen 2

print("=== DETAIL TRANSAKSI HARGA DETIK 0, DETIK 5, DETIK 10 ===")
for mint, evs in tokens_by_mint.items():
    evs.sort(key=lambda x: x.get("t", 0))
    first_buy = next((e for e in evs if e.get("e") == "buy"), None)
    if not first_buy: continue
    qa = float(first_buy.get("qa") or 0)
    if qa < 20: continue # Hanya koin 30 SOL
    
    t0 = first_buy.get("t", 0)
    p0 = float(first_buy.get("pu") or 0)
    sym = first_buy.get("bs") or first_buy.get("bn") or mint[:8]
    dur = evs[-1].get("t", 0) - t0
    
    # Ambil seluruh harga dan waktunya
    timeline = [(e.get("t") - t0, float(e.get("pu") or 0), e.get("e"), float(e.get("qa") or 0)) for e in evs]
    
    print(f"\n🪙 {sym:<12} [{mint[:8]}...] | Durasi: {dur}s | p0: ${p0:.8f}")
    for sec, p, act, sol in timeline[:8]:
        roi = ((p - p0) / p0) * 100
        print(f"   Detik {sec:2d}s: {act.upper()} {sol:.2f} SOL | Price: ${p:.8f} | ROI vs Entry: {roi:+6.1f}%")
