import subprocess
import re
import json
from datetime import datetime

# Ambil log lengkap journalctl sejak kemarin jam 16:00
cmd = ["journalctl", "--user", "-u", "crypto-bot-wallet-follower.service", "--since", "2026-11-09 16:00:00", "--no-pager"]
proc = subprocess.run(cmd, capture_output=True, text=True)
lines = proc.stdout.splitlines()

print(f"Total lines loaded: {len(lines)}")

# Group A: Kemarin Sore (Rugpull Kilat < 3 Menit)
group_a = [
    {"name": "CURVD (G1)", "mint": "As7LtfBT", "time": "17:49:23", "rug_sec": 47},
    {"name": "BANK (G1)",  "mint": "BBv5ajTP", "time": "18:09:22", "rug_sec": 57},
    {"name": "大火箭 (G2)", "mint": "HSyVgza2", "time": "17:28:09", "rug_sec": 63},
    {"name": "大火箭 (G3)", "mint": "SuGPTiWZ", "time": "17:30:03", "rug_sec": 185},
    {"name": "CURVD (G2)", "mint": "6RU23hjb", "time": "17:51:11", "rug_sec": 216}
]

# Group B: Semalam (Runner Panjang > 15 Menit)
group_b = [
    {"name": "BMT (G2)",      "mint": "5an3J1W6", "time": "00:29:52", "run_min": 47},
    {"name": "Pepetide (G2)", "mint": "2cPZUG2S", "time": "23:07:23", "run_min": 40},
    {"name": "HWAN",          "mint": "rAAJXcoA", "time": "03:45:58", "run_min": 30},
    {"name": "FAIR",          "mint": "B3osEwi1", "time": "02:54:26", "run_min": 38},
    {"name": "MEMEMAN (G3)",  "mint": "3VqLDzWc", "time": "06:48:41", "run_min": 25}
]

def analyze_first_5_seconds(token_list, label):
    print(f"\n=======================================================")
    print(f"🔬 FORENSIK TICK-BY-TICK DETIK 0-5: {label}")
    print(f"=======================================================")
    
    for item in token_list:
        mint = item["mint"]
        name = item["name"]
        
        # Cari baris-baris terkait mint ini
        token_lines = [l for l in lines if mint in l]
        
        # Cari waktu open
        open_time_str = item["time"]
        try:
            dt_open = datetime.strptime(open_time_str, "%H:%M:%S")
        except:
            dt_open = None
            
        first_5s_events = []
        for l in token_lines:
            m_time = re.search(r"^[A-Z][a-z]{2}\s+\d+\s+(\d+:\d+:\d+)", l)
            if not m_time: continue
            t_str = m_time.group(1)
            if dt_open:
                dt_curr = datetime.strptime(t_str, "%H:%M:%S")
                diff = (dt_curr - dt_open).total_seconds()
                # Tangani cross midnight
                if diff < -80000: diff += 86400
                elif diff > 80000: diff -= 86400
                
                if 0 <= diff <= 5:
                    first_5s_events.append((diff, t_str, l))
                    
        # Parse events dalam 5s
        buys = 0
        sells = 0
        sell_vols_sol = []
        buy_vols_sol = []
        exchanges = set()
        dev_lines = []
        
        for diff, t_str, l in first_5s_events:
            # Cek event raw
            if '"e":"buy"' in l or "BUY" in l:
                buys += 1
                m_qa = re.search(r'"qa":"([0-9\.]+)"', l)
                if m_qa: buy_vols_sol.append(float(m_qa.group(1)))
            if '"e":"sell"' in l or "SELL" in l:
                sells += 1
                m_qa = re.search(r'"qa":"([0-9\.]+)"', l)
                if m_qa: sell_vols_sol.append(float(m_qa.group(1)))
            m_ex = re.search(r"Exchange:\s+([a-zA-Z0-9_]+)", l)
            if m_ex: exchanges.add(m_ex.group(1))
            m_plf = re.search(r'"plf":"([a-zA-Z0-9_]+)"', l)
            if m_plf and m_plf.group(1): exchanges.add(m_plf.group(1))
            if "DEV-" in l: dev_lines.append(l)

        # Cek RPC log count dalam 1s
        txs_1s = None
        for l in token_lines:
            m_tx1 = re.search(r"On-Chain\s+(\d+)\s+txs", l)
            m_tx2 = re.search(r"Terdeteksi\s+(\d+)\s+transaksi", l)
            if m_tx1: txs_1s = int(m_tx1.group(1))
            elif m_tx2: txs_1s = int(m_tx2.group(1))
            
        print(f"\n🪙 {name} [{mint}] (Start: {open_time_str} WIB)")
        print(f"   • On-chain density 1s : {txs_1s if txs_1s else 'N/A'} txs")
        print(f"   • Detik 0-5 Events    : {buys}x Buy, {sells}x Sell")
        print(f"   • Volume Sell MEV 0-5s: {sell_vols_sol[:5]} SOL")
        print(f"   • Exchange / AMM      : {list(exchanges)}")

analyze_first_5_seconds(group_a, "GROUP A: KEMARIN SORE (RUGPULL KILAT < 3 MENIT)")
analyze_first_5_seconds(group_b, "GROUP B: SEMALAM (RUNNER PANJANG > 15 MENIT)")
