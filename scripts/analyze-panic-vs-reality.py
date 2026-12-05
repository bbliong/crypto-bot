import subprocess
import re
import json
from datetime import datetime

with open("data/dryrun-3scenarios-live.json") as f:
    d = json.load(f)

beta_trades = d["s13_beta"]["closedTrades"][:15]

cmd = ["journalctl", "--user", "-u", "crypto-bot-wallet-follower.service", "--since", "2026-11-09 22:00:00", "--no-pager"]
proc = subprocess.run(cmd, capture_output=True, text=True)
all_lines = proc.stdout.splitlines()

report = []

for t in beta_trades:
    sym = t["symbol"]
    mint = t["mint"]
    opened_at = t["openedAt"]
    closed_at = t["closedAt"]
    
    t_open = datetime.fromtimestamp(opened_at/1000)
    open_str = t_open.strftime("%H:%M:%S")
    
    # 1. Kapan Dev RemoveLiquidity terjadi untuk token ini?
    # Cari tx remove liquidity setelah open_str
    rug_time = None
    rug_sec = None
    
    # Kapan Whale pertama kali SELL?
    whale_first_sell_time = None
    whale_first_sell_sec = None
    
    # Kapan Peak Price terjadi?
    prices = []
    
    mint_pfx = mint[:8]
    for l in all_lines:
        m_time = re.search(r"^[A-Z][a-z]{2}\s+\d+\s+(\d+:\d+:\d+)", l)
        t_str = m_time.group(1) if m_time else ""
        
        if (mint_pfx in l or mint in l):
            # Cek harga
            m_p = re.search(r"Price:\s+\$([0-9\.]+)", l)
            m_pu = re.search(r'"pu":"([0-9\.]+)"', l)
            p_val = float(m_p.group(1)) if m_p else (float(m_pu.group(1)) if m_pu else None)
            if p_val and p_val > 0:
                prices.append((t_str, p_val))
                
            # Cek whale sell
            if not whale_first_sell_time and "SELL" in l and ("PARTIAL_SELL" in l or "SELL_ALL" in l or '"e":"sell"' in l):
                whale_first_sell_time = t_str
                try:
                    dt_open = datetime.strptime(open_str, "%H:%M:%S")
                    dt_wsell = datetime.strptime(t_str, "%H:%M:%S")
                    diff = (dt_wsell - dt_open).total_seconds()
                    if diff >= 0:
                        whale_first_sell_sec = diff
                    else:
                        whale_first_sell_time = None
                except: pass
                
        # Cek dev kuras / remove liquidity
        if ("RemoveLiquidity" in l or "penarikan/kuras" in l) and t_str >= open_str and not rug_time:
            # cek jika line berikutnya atau line ini cocok
            rug_time = t_str
            try:
                dt_open = datetime.strptime(open_str, "%H:%M:%S")
                dt_rug = datetime.strptime(t_str, "%H:%M:%S")
                rug_sec = (dt_rug - dt_open).total_seconds()
            except: pass

    # Hitung peak
    if prices:
        base_p = prices[0][1]
        highest_p = max(p[1] for p in prices)
        peak_tick = [p for p in prices if p[1] == highest_p][0]
        peak_gain = ((highest_p - base_p)/base_p) * 100
        try:
            dt_open = datetime.strptime(open_str, "%H:%M:%S")
            dt_peak = datetime.strptime(peak_tick[0], "%H:%M:%S")
            peak_sec = (dt_peak - dt_open).total_seconds()
        except: peak_sec = 0
    else:
        base_p = 0
        highest_p = 0
        peak_gain = 0
        peak_sec = 0

    report.append({
        "symbol": sym,
        "mint": mint_pfx,
        "open": open_str,
        "panic_exit": f"{((closed_at - opened_at)/1000):.1f}s",
        "whale_first_sell": f"+{whale_first_sell_sec:.0f}s" if whale_first_sell_sec is not None else "N/A",
        "peak_gain": f"{peak_gain:+.1f}%",
        "peak_time_sec": f"+{peak_sec:.0f}s ({peak_sec/60:.1f}m)",
        "rug_time": f"+{rug_sec:.0f}s ({rug_sec/60:.1f}m)" if rug_sec is not None else "Belum Kuras / Masih Hidup"
    })

print("="*115)
print(f"{'TOKEN':12} | {'MINT':8} | {'OPEN':8} | {'KITA EXIT':10} | {'WHALE SELL #1':14} | {'PEAK GAIN':10} | {'PEAK OCCURRED':16} | {'DEV RUGPULL'}")
print("="*115)
for r in report:
    print(f"{r['symbol']:12} | {r['mint']:8} | {r['open']:8} | {r['panic_exit']:10} | {r['whale_first_sell']:14} | {r['peak_gain']:10} | {r['peak_time_sec']:16} | {r['rug_time']}")
print("="*115)
