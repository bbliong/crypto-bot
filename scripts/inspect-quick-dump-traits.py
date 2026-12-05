import subprocess
import re
import json
from datetime import datetime

cmd = ["journalctl", "--user", "-u", "crypto-bot-wallet-follower.service", "--since", "2026-11-09 16:00:00", "--no-pager"]
proc = subprocess.run(cmd, capture_output=True, text=True)
lines = proc.stdout.splitlines()

# Cari korelasi antara Quick Dump vs Runner
# Kita periksa:
# 1. Jeda waktu antara pembuatan Pool AMM oleh Dev dan First Buy Whale
# 2. Apakah Dev Wallet sama dengan token sebelumnya (Re-deploy Gen 1 vs Gen 2 vs Gen 3)
# 3. Dev Funding Wallet

quick_dumps = [
    {"sym": "大火箭 (G2)", "mint": "HSyVgza2", "time": "17:28:09"},
    {"sym": "大火箭 (G3)", "mint": "SuGPTiWZ", "time": "17:30:03"},
    {"sym": "CURVD (G1)", "mint": "As7LtfBT", "time": "17:49:23"},
    {"sym": "CURVD (G2)", "mint": "6RU23hjb", "time": "17:51:11"},
    {"sym": "BANK (G1)",  "mint": "BBv5ajTP", "time": "18:09:22"},
    {"sym": "BANK (G2)",  "mint": "F77ybbXu", "time": "18:11:02"},
    {"sym": "GTA",        "mint": "7m58ZYiQ", "time": "22:11:49"},
    {"sym": "PERPULATOR (G1)", "mint": "GeqCGpXe", "time": "07:15:02"},
    {"sym": "PERPULATOR (G2)", "mint": "FtwCNs2P", "time": "07:16:03"},
    {"sym": "PERPULATOR (G3)", "mint": "ARpp3nXc", "time": "07:36:04"},
    {"sym": "69 (G1)",    "mint": "9k2L4t9e", "time": "08:23:02"},
    {"sym": "69 (G2)",    "mint": "5vLp3k8e", "time": "08:24:03"},
    {"sym": "69 (G3)",    "mint": "7tNm4p9e", "time": "08:25:06"}
]

runners = [
    {"sym": "Pepetide (G2)", "mint": "2cPZUG2S", "time": "23:07:23"},
    {"sym": "BMT (G2)",      "mint": "5an3J1W6", "time": "00:29:52"},
    {"sym": "TREMP",         "mint": "7hU4R8h9", "time": "01:19:02"},
    {"sym": "TJR (G2)",      "mint": "HyHgNNv2", "time": "02:28:19"},
    {"sym": "FAIR",          "mint": "B3osEwi1", "time": "02:54:26"},
    {"sym": "HWAN",          "mint": "rAAJXcoA", "time": "03:45:58"},
    {"sym": "牛逼",            "mint": "5SHrq2mv", "time": "06:11:30"},
    {"sym": "MEMEMAN (G3)",  "mint": "3VqLDzWc", "time": "06:48:41"},
    {"sym": "MEOW",          "mint": "8kLm3p9e", "time": "08:32:18"}
]

def inspect_group_dev_traits(items, label):
    print(f"\n=======================================================")
    print(f"📊 ANALISIS TRAITS: {label}")
    print(f"=======================================================")
    
    for item in items:
        sym = item["sym"]
        t_str = item["time"]
        
        # Cari baris sekitar waktu ini
        surrounding = []
        for idx, l in enumerate(lines):
            if t_str in l and ("DEV-RADAR TRIGGER" in l or "DEV-RESOLVER" in l or "TARGET ACTIVITY] BUY" in l):
                surrounding.extend(lines[max(0, idx-5):idx+15])
                break
                
        # Parse info
        pool_type = "N/A"
        dev_w = "N/A"
        fund_w = "N/A"
        pool_tx_delay_sec = "N/A"
        whale_buy_amt = "N/A"
        
        pool_time = None
        whale_time = None
        
        for l in surrounding:
            if "Tipe Pool" in l:
                m = re.search(r"Tipe Pool\s+:\s+(.*)", l)
                if m: pool_type = m.group(1).strip()
            if "DEV-RESOLVER" in l:
                m_d = re.search(r"Dev=([a-zA-Z0-9]{8})", l)
                m_f = re.search(r"Funding=([a-zA-Z0-9]{8})", l)
                if m_d: dev_w = m_d.group(1) + "..."
                if m_f: fund_w = m_f.group(1) + "..."
            if "DEV-RADAR TRIGGER] Dev" in l:
                m_time = re.search(r"^[A-Z][a-z]{2}\s+\d+\s+(\d+:\d+:\d+)", l)
                if m_time: pool_time = m_time.group(1)
            if "TARGET ACTIVITY] BUY" in l and "FIRST_BUY" in l:
                m_time = re.search(r"^[A-Z][a-z]{2}\s+\d+\s+(\d+:\d+:\d+)", l)
                if m_time: whale_time = m_time.group(1)
                m_sol = re.search(r"Amount:.*Target USD:\s+\$([0-9\.]+)", l)
                # or in next lines
                
        if pool_time and whale_time:
            try:
                t1 = datetime.strptime(pool_time, "%H:%M:%S")
                t2 = datetime.strptime(whale_time, "%H:%M:%S")
                pool_tx_delay_sec = f"{(t2 - t1).total_seconds():.0f}s"
            except: pass
            
        print(f"🪙 {sym:16} | Pool: {pool_type:15} | Dev: {dev_w} | Delay Pool->Whale: {pool_tx_delay_sec}")

inspect_group_dev_traits(quick_dumps, "GROUP 1: QUICK DUMP (< 1 MENIT)")
inspect_group_dev_traits(runners, "GROUP 2: RUNNERS (15-45 MENIT)")
