import json

with open("data/all_winners_tick_breakdown.json") as f:
    winners = json.load(f)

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

# Kita cek BTC Gen 2 (FKNUUwT5...)
mint = next((m for m in tokens_by_mint if m.startswith("FKNUUwT5")), None)
evs = tokens_by_mint[mint]
evs.sort(key=lambda x: x.get("t", 0))
t0 = evs[0].get("t", 0)

print("=== CHRONOLOGY TRANSAKSI BTC GEN 2 DI 5 MENIT PERTAMA ===")
for e in evs[:25]:
    age = e.get("t", 0) - t0
    act = e.get("e").upper()
    sol = float(e.get("qa") or 0)
    p = float(e.get("pu") or 0)
    b = float(e.get("b") or 0)
    p0 = float(evs[0].get("pu") or 0)
    gain = ((p - p0) / p0) * 100
    print(f"  Detik {age:3d}s: {act} {sol:4.2f} SOL | Price: ${p:.8f} (+{gain:6.1f}%) | Sisa Koin: {b/1e6:.1f}M")
