import json
import subprocess
import re

# Ambil log GMGN WS RAW ITEM untuk token GTA, CURVD, BANK, RING, Pepetide
targets = ['GTA', 'CURVD', 'BANK', 'RING', 'CsvsmGM3']

cmd = ["journalctl", "--user", "-u", "crypto-bot-wallet-follower.service", "--since", "2026-11-08 00:00:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
assert proc.stdout is not None

events_by_mint = {}
for line in proc.stdout:
    if "Raw: " in line:
        try:
            d = json.loads(line[line.index("Raw: ") + 5:].strip())
            m = d.get("a")
            sym = d.get("bs") or d.get("bn") or ""
            if any(t in sym or t in m for t in targets):
                if m not in events_by_mint: events_by_mint[m] = []
                events_by_mint[m].append(d)
        except: pass

print(f"Total target tokens found: {len(events_by_mint)}")

for mint, evs in events_by_mint.items():
    evs.sort(key=lambda x: (x.get("t", 0), int(x.get("si", 0) or 0)))
    first_buy = next((e for e in evs if e.get("e") == "buy"), None)
    if not first_buy: continue
    qa = float(first_buy.get("qa") or 0)
    if qa < 20.0: continue
    
    sym = first_buy.get("bs") or first_buy.get("bn")
    whale_avg_p0 = float(first_buy.get("pu") or 0)
    whale_wallet = first_buy.get("ad")
    t0 = first_buy.get("t", 0)
    
    print(f"\n=======================================================")
    print(f"🪙 {sym} [{mint[:8]}...] | Whale: {whale_wallet[:8]}.. ({qa:.1f} SOL)")
    print(f"   Whale Average Price (pu): ${whale_avg_p0:.8f}")
    
    # Ambil 5 event pertama setelah first buy
    subsequent_evs = evs[1:8]
    print(f"   Trade berikutnya pasca-Whale:")
    for e in subsequent_evs:
        dt = e.get("t", 0) - t0
        side = e.get("e").upper()
        sol = float(e.get("qa") or 0)
        pu = float(e.get("pu") or 0)
        w = e.get("ad", "")[:8]
        is_whale = (e.get("ad") == whale_wallet)
        role = "WHALE" if is_whale else "RETAIL/MEV"
        p_diff = ((pu - whale_avg_p0) / whale_avg_p0) * 100
        print(f"     +{dt:4.1f}s | [{role:<10}] {side:4} {sol:5.2f} SOL @ ${pu:.8f} (Gap vs pu: {p_diff:+6.1f}%) | tx: {e.get('h')[:8]}..")
