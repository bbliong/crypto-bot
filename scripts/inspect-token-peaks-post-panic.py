import subprocess
import re
import json
from datetime import datetime

# Load closed trades from dryrun
with open("data/dryrun-3scenarios-live.json") as f:
    d = json.load(f)

beta_trades = d["s13_beta"]["closedTrades"][:15]

# Baca journalctl log sejak 22:00
cmd = ["journalctl", "--user", "-u", "crypto-bot-wallet-follower.service", "--since", "2026-11-09 22:00:00", "--no-pager"]
proc = subprocess.run(cmd, capture_output=True, text=True)
lines = proc.stdout.splitlines()

print(f"Total journalctl lines to scan: {len(lines)}")

results = []

for t in beta_trades:
    sym = t["symbol"]
    mint = t["mint"]
    opened_at = t["openedAt"]
    closed_at = t["closedAt"]
    panic_dur_sec = (closed_at - opened_at) / 1000
    
    # Kumpulkan semua baris yang menyebutkan mint ini atau symbol ini sekitar waktu opened_at
    # Kita cari semua event TARGET ACTIVITY atau raw price updates
    mint_lines = [l for l in lines if mint[:8] in l or (sym in l and "TARGET ACTIVITY" in l)]
    
    prices = []
    whale_sells = []
    dev_removals = []
    
    for l in mint_lines:
        m_time = re.search(r"^[A-Z][a-z]{2}\s+\d+\s+(\d+:\d+:\d+)", l)
        t_str = m_time.group(1) if m_time else ""
        
        # Cari price
        m_price = re.search(r"Price:\s+\$([0-9\.]+)", l)
        m_pu = re.search(r'"pu":"([0-9\.]+)"', l)
        
        p_val = None
        if m_price:
            p_val = float(m_price.group(1))
        elif m_pu:
            p_val = float(m_pu.group(1))
            
        if p_val and p_val > 0:
            prices.append((t_str, p_val))
            
        if "SELL" in l and ("PARTIAL_SELL" in l or "SELL_ALL" in l or '"e":"sell"' in l):
            whale_sells.append(t_str)
            
        if "penarikan/kuras kas Dev" in l or "RemoveLiquidity" in l:
            dev_removals.append(t_str)
            
    # Analisis harga
    if prices:
        first_price = prices[0][1]
        max_price = max(p[1] for p in prices)
        max_price_time = [p[0] for p in prices if p[1] == max_price][0]
        peak_gain_pct = ((max_price - first_price) / first_price) * 100
        total_ticks = len(prices)
        last_price = prices[-1][1]
        final_change_pct = ((last_price - first_price) / first_price) * 100
    else:
        first_price = 0
        max_price = 0
        peak_gain_pct = 0
        max_price_time = ""
        total_ticks = 0
        last_price = 0
        final_change_pct = 0
        
    results.append({
        "symbol": sym,
        "mint": mint[:8],
        "opened_time": datetime.fromtimestamp(opened_at/1000).strftime("%H:%M:%S"),
        "panic_exit_sec": f"{panic_dur_sec:.1f}s",
        "first_price": first_price,
        "max_price": max_price,
        "max_gain": f"{peak_gain_pct:+.1f}%",
        "ticks_count": total_ticks,
        "whale_sells_count": len(whale_sells),
        "dev_removal_time": dev_removals[0] if dev_removals else "N/A"
    })

print("\n" + "="*80)
print(f"{'TOKEN':12} | {'MASUK':8} | {'EXIT S13':8} | {'ENTRY PX':12} | {'PEAK PX':12} | {'MAX GAIN':10} | {'WHALE SELLS':11} | {'DEV RUG'}")
print("="*80)
for r in results:
    print(f"{r['symbol']:12} | {r['opened_time']:8} | {r['panic_exit_sec']:8} | ${r['first_price']:.8f} | ${r['max_price']:.8f} | {r['max_gain']:10} | {r['whale_sells_count']:11} | {r['dev_removal_time']}")
print("="*80)
