import subprocess
import re
import json
from datetime import datetime

with open("data/dryrun-3scenarios-live.json") as f:
    d = json.load(f)

beta_trades = d["s13_beta"]["closedTrades"][:15]

cmd = ["journalctl", "--user", "-u", "crypto-bot-wallet-follower.service", "--since", "2026-11-09 22:00:00", "--no-pager"]
proc = subprocess.run(cmd, capture_output=True, text=True)
lines = proc.stdout.splitlines()

print(f"Scanning strictly by MINT on {len(lines)} lines...\n")

analysis = []

for t in beta_trades:
    sym = t["symbol"]
    mint = t["mint"]
    opened_at = t["openedAt"]
    closed_at = t["closedAt"]
    entry_price = t.get("avgEntryPriceUsd", 0.000039)
    
    # Filter STRICTLY by mint
    mint_pfx = mint[:8]
    p_ticks = []
    
    for l in lines:
        if mint_pfx in l or mint in l:
            # Extract timestamp
            m_time = re.search(r"^[A-Z][a-z]{2}\s+\d+\s+(\d+:\d+:\d+)", l)
            t_str = m_time.group(1) if m_time else ""
            
            m_p = re.search(r"Price:\s+\$([0-9\.]+)", l)
            m_pu = re.search(r'"pu":"([0-9\.]+)"', l)
            m_amm = re.search(r"Harga AMM.*?:\s+\$([0-9\.]+)", l)
            
            p_val = None
            if m_p: p_val = float(m_p.group(1))
            elif m_pu: p_val = float(m_pu.group(1))
            elif m_amm: p_val = float(m_amm.group(1))
            
            if p_val and p_val > 0:
                p_ticks.append((t_str, p_val, l))

    if p_ticks:
        # Sort by timestamp
        base_p = p_ticks[0][1]
        highest_p = max(pt[1] for pt in p_ticks)
        highest_tick = [pt for pt in p_ticks if pt[1] == highest_p][0]
        
        # Calculate when peak happened relative to open
        t_open = datetime.fromtimestamp(opened_at/1000)
        try:
            t_peak = datetime.strptime(highest_tick[0], "%H:%M:%S")
            t_open_dt = datetime.strptime(t_open.strftime("%H:%M:%S"), "%H:%M:%S")
            diff_sec = (t_peak - t_open_dt).total_seconds()
        except:
            diff_sec = 0
            
        peak_gain = ((highest_p - base_p) / base_p) * 100
        
        # Check prices at 5s, 10s, 30s, 60s
        analysis.append({
            "symbol": sym,
            "mint": mint_pfx,
            "open_time": t_open.strftime("%H:%M:%S"),
            "base_price": base_p,
            "peak_price": highest_p,
            "peak_gain": peak_gain,
            "peak_time": highest_tick[0],
            "peak_sec_after_open": diff_sec,
            "ticks_count": len(p_ticks)
        })

print("="*95)
print(f"{'TOKEN':12} | {'MINT':8} | {'OPEN':8} | {'BASE PX':12} | {'PEAK PX':12} | {'PEAK GAIN':10} | {'PEAK AT':12}")
print("="*95)
for a in analysis:
    print(f"{a['symbol']:12} | {a['mint']:8} | {a['open_time']:8} | ${a['base_price']:.8f} | ${a['peak_price']:.8f} | {a['peak_gain']:+8.1f}%  | +{a['peak_sec_after_open']:.0f}s ({a['peak_time']})")
print("="*95)
