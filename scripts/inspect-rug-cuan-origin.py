import json
import subprocess
import re
from datetime import datetime, timezone, timedelta

wib = timezone(timedelta(hours=7))

with open('data/backtest_scenario_13_centaur.json') as f:
    data = json.load(f)

targets = ['GTA', 'CURVD', 'BANK', 'PERPULATOR', '大火箭', '69']

# Ambil raw logs untuk token-token ini
cmd = ["journalctl", "--user", "-u", "crypto-bot-wallet-follower.service", "--since", "2026-11-08 00:00:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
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

print("="*100)
for q in targets:
    matches = [d for d in data if q in d['symbol']]
    for m in matches:
        mint = m['mint']
        evs = events_by_mint.get(mint, [])
        evs.sort(key=lambda x: (x.get("t", 0), int(x.get("si", 0) or 0)))
        t0 = evs[0].get('t', 0) if evs else 0
        
        print(f"\n🪙 {m['symbol']} ({mint[:8]}...) - Launch: {m['timeWib']} WIB")
        print(f"   Backtest: p0=${m['p0']:.8f} -> Exit @ +{m['exit_time_sec']}s (${m['exit_price']:.8f}) = ROI: {m['roi_pct']:+.1f}%")
        print(f"   Raw Ticks 0s s/d 35s:")
        for idx, e in enumerate(evs):
            dt = e.get('t', 0) - t0
            if dt <= 40:
                side = e.get('e', '').upper()
                sol = float(e.get('qa', 0) or 0)
                usd = float(e.get('au', 0) or 0)
                pu = float(e.get('pu', 0) or 0)
                wallet = e.get('ad', '')[:8]
                tx = e.get('h', '')[:10]
                print(f"     +{dt:4.1f}s | {side:4} {sol:6.2f} SOL (${usd:7.2f}) @ ${pu:.8f} | wallet: {wallet}.. | tx: {tx}..")
