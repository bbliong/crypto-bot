import json
import subprocess

targets = ['GTA', 'CURVD', 'BANK', 'PERPULATOR', '大火箭', '69', 'RING']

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

print("="*110)
print(f"{'TOKEN & TIME':<22} | {'WHALE AVG (pu)':<16} | {'ACTUAL AMM ENTRY':<18} | {'EXIT @ 20-25s':<16} | {'REAL GAIN (%)'}")
print("="*110)

for mint, evs in events_by_mint.items():
    evs.sort(key=lambda x: (x.get("t", 0), int(x.get("si", 0) or 0)))
    first_buy = next((e for e in evs if e.get("e") == "buy"), None)
    if not first_buy: continue
    qa = float(first_buy.get("qa") or 0)
    if qa < 20.0: continue
    
    t0 = first_buy.get("t", 0)
    sym = first_buy.get("bs") or first_buy.get("bn")
    whale_avg_p0 = float(first_buy.get("pu") or 0)
    
    # Apa harga trade PERTAMA setelah Whale (yaitu harga spot AMM saat bot kita mau beli)?
    if len(evs) < 2: continue
    second_ev = evs[1]
    # Harga spot AMM setelah whale selesai beli:
    actual_entry_p = float(second_ev.get("pu") or whale_avg_p0)
    
    # Harga di detik 20-25 (sebelum bom whale banting)
    evs_20_25s = [e for e in evs if 18 <= (e.get("t", 0) - t0) <= 25 and float(e.get("pu") or 0) > 0]
    if not evs_20_25s:
        # cari trade terakhir sebelum detik 25
        evs_sub25 = [e for e in evs if (e.get("t", 0) - t0) <= 25 and float(e.get("pu") or 0) > 0]
        exit_ev = evs_sub25[-1] if len(evs_sub25) > 1 else second_ev
    else:
        exit_ev = evs_20_25s[-1]
        
    exit_p = float(exit_ev.get("pu") or actual_entry_p)
    dt_exit = exit_ev.get("t", 0) - t0
    
    # Hitung Real Gain jika kita beli di actual_entry_p dan jual di exit_p
    real_gain = ((exit_p - actual_entry_p) / actual_entry_p) * 100
    
    # Hitung Fake Backtest Gain jika diasumsikan beli di whale_avg_p0
    fake_gain = ((exit_p - whale_avg_p0) / whale_avg_p0) * 100
    
    t_str = first_buy.get("t", 0)
    from datetime import datetime, timezone, timedelta
    wib = timezone(timedelta(hours=7))
    dt_str = datetime.fromtimestamp(t_str, wib).strftime("%H:%M:%S")
    
    print(f"{sym[:10]} ({dt_str}) | ${whale_avg_p0:.8f} | ${actual_entry_p:.8f} | ${exit_p:.8f} (+{dt_exit}s) | REAL: {real_gain:+6.1f}% (Backtest Halusinasi: {fake_gain:+6.1f}%)")
