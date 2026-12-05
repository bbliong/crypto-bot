import subprocess
import re
import json
from datetime import datetime

cmd = ["journalctl", "--user", "-u", "crypto-bot-wallet-follower.service", "--since", "2026-11-09 16:00:00", "--no-pager"]
proc = subprocess.run(cmd, capture_output=True, text=True)
all_lines = proc.stdout.splitlines()

tokens = [
    {"name": "CURVD (G1 - Sore)", "mint": "As7LtfBT", "start": "17:49:23"},
    {"name": "CURVD (G2 - Sore)", "mint": "6RU23hjb", "start": "17:51:11"},
    {"name": "HWAN (Semalam)",    "mint": "rAAJXcoA", "start": "03:45:58"},
    {"name": "FAIR (Semalam)",    "mint": "B3osEwi1", "start": "02:54:26"},
    {"name": "MEMEMAN (Semalam)", "mint": "3VqLDzWc", "start": "06:48:41"}
]

for tok in tokens:
    mint = tok["mint"]
    name = tok["name"]
    start_str = tok["start"]
    dt_start = datetime.strptime(start_str, "%H:%M:%S")
    
    raw_events = []
    for l in all_lines:
        if mint in l and "GMGN WS RAW ITEM" in l:
            m_time = re.search(r"^[A-Z][a-z]{2}\s+\d+\s+(\d+:\d+:\d+)", l)
            t_str = m_time.group(1) if m_time else ""
            m_raw = re.search(r'Raw:\s+({.*})', l)
            if m_raw:
                try:
                    ev_json = json.loads(m_raw.group(1))
                    raw_events.append((t_str, ev_json))
                except: pass
                
    print(f"\n=======================================================")
    print(f"🪙 {name} [{mint}] (Start: {start_str} WIB)")
    print(f"   Total WS Raw Events Whale: {len(raw_events)}")
    
    # Cari kapan Whale melakukan sell terbesar (Heavy Dump)
    max_sell_sol = 0
    max_sell_time = ""
    max_sell_diff = 0
    
    for t_str, ev in raw_events:
        if ev.get("e") == "sell":
            sol_vol = float(ev.get("qa", 0))
            if sol_vol > max_sell_sol:
                max_sell_sol = sol_vol
                max_sell_time = t_str
                dt_ev = datetime.strptime(t_str, "%H:%M:%S")
                diff = (dt_ev - dt_start).total_seconds()
                if diff < -80000: diff += 86400
                elif diff > 80000: diff -= 86400
                max_sell_diff = diff
                
    print(f"   🚨 Sell Terbesar Whale: {max_sell_sol:.2f} SOL pada +{max_sell_diff:.0f}s ({max_sell_time} WIB)")
    
    # Cetak 6 event pertama
    print(f"   📋 6 Event Pertama:")
    for idx, (t_str, ev) in enumerate(raw_events[:6], 1):
        dt_ev = datetime.strptime(t_str, "%H:%M:%S")
        diff = (dt_ev - dt_start).total_seconds()
        if diff < -80000: diff += 86400
        elif diff > 80000: diff -= 86400
        e_type = ev.get("e", "").upper()
        sol_v = float(ev.get("qa", 0))
        p = float(ev.get("pu", 0))
        print(f"      [#{idx}] +{diff:4.1f}s | {e_type:4} | SOL: {sol_v:6.2f} | Price: ${p:.8f}")
