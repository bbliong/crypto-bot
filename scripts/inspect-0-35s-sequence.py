import subprocess
import re
import json
from datetime import datetime

cmd = ["journalctl", "--user", "-u", "crypto-bot-wallet-follower.service", "--since", "2026-11-09 16:00:00", "--no-pager"]
proc = subprocess.run(cmd, capture_output=True, text=True)
lines = proc.stdout.splitlines()

quick_dumps = [
    {"sym": "大火箭 (G2)", "mint": "HSyVgza2", "time": "17:28:09"},
    {"sym": "BANK (G1)",  "mint": "BBv5ajTP", "time": "18:09:22"},
    {"sym": "CURVD (G2)", "mint": "6RU23hjb", "time": "17:51:11"},
    {"sym": "GTA",        "mint": "7m58ZYiQ", "time": "22:11:49"},
    {"sym": "PERPULATOR (G1)", "mint": "GeqCGpXe", "time": "07:15:02"},
    {"sym": "69 (G1)",    "mint": "DatGC5Lp", "time": "08:39:35"}
]

runners = [
    {"sym": "Pepetide (G2)", "mint": "2cPZUG2S", "time": "23:07:23"},
    {"sym": "BMT (G2)",      "mint": "5an3J1W6", "time": "00:29:52"},
    {"sym": "TJR (G2)",      "mint": "HyHgNNv2", "time": "02:28:19"},
    {"sym": "FAIR",          "mint": "B3osEwi1", "time": "02:54:26"},
    {"sym": "HWAN",          "mint": "rAAJXcoA", "time": "03:45:58"},
    {"sym": "MEMEMAN (G3)",  "mint": "3VqLDzWc", "time": "06:48:41"}
]

def print_cadence_0_35s(items, label):
    print(f"\n{'='*75}")
    print(f"🔬 URUTAN EVENT WHALE DETIK 0-35s: {label}")
    print(f"{'='*75}")
    
    for item in items:
        mint = item["mint"]
        sym = item["sym"]
        t_start = datetime.strptime(item["time"], "%H:%M:%S")
        
        events = []
        for l in lines:
            if mint in l and "GMGN WS RAW ITEM" in l:
                m_time = re.search(r"^[A-Z][a-z]{2}\s+\d+\s+(\d+:\d+:\d+)", l)
                t_str = m_time.group(1) if m_time else ""
                m_raw = re.search(r'Raw:\s+({.*})', l)
                if m_raw:
                    try:
                        ev_json = json.loads(m_raw.group(1))
                        if ev_json.get("m") == "3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34":
                            events.append((t_str, ev_json))
                    except: pass
                    
        print(f"\n🪙 {sym} (Start: {item['time']} WIB) - Total Events 0-35s:")
        
        seq = []
        for t_str, ev in events:
            t_ev = datetime.strptime(t_str, "%H:%M:%S")
            diff = (t_ev - t_start).total_seconds()
            if diff < -80000: diff += 86400
            elif diff > 80000: diff -= 86400
            
            if 0 <= diff <= 35:
                e_type = ev.get("e", "").upper()
                sol_v = float(ev.get("qa", 0))
                p = float(ev.get("pu", 0))
                seq.append(f"+{diff:4.1f}s: {e_type:4} {sol_v:5.2f} SOL ($ {p:.7f})")
                
        for s in seq:
            print("   " + s)

print_cadence_0_35s(quick_dumps, "QUICK DUMP (< 1 MENIT)")
print_cadence_0_35s(runners, "RUNNERS (15-45 MENIT)")
