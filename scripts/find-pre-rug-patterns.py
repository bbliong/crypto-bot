import subprocess
import re
import json
from datetime import datetime

cmd = ["journalctl", "--user", "-u", "crypto-bot-wallet-follower.service", "--since", "2026-11-09 16:00:00", "--no-pager"]
proc = subprocess.run(cmd, capture_output=True, text=True)
lines = proc.stdout.splitlines()

# List koin Rugpull Kilat vs Runner Panjang
tokens = [
    # Quick Rugpulls (< 1 min)
    {"type": "RUGPULL_KILAT", "name": "CURVD (G1)", "mint": "As7LtfBT", "start": "17:49:23"},
    {"type": "RUGPULL_KILAT", "name": "CURVD (G2)", "mint": "6RU23hjb", "start": "17:51:11"},
    {"type": "RUGPULL_KILAT", "name": "BANK (G1)",  "mint": "BBv5ajTP", "start": "18:09:22"},
    {"type": "RUGPULL_KILAT", "name": "大火箭 (G2)", "mint": "HSyVgza2", "start": "17:28:09"},
    {"type": "RUGPULL_KILAT", "name": "大火箭 (G3)", "mint": "SuGPTiWZ", "start": "17:30:03"},
    
    # Runners (> 15 min)
    {"type": "RUNNER_PANJANG", "name": "BMT (G2)",      "mint": "5an3J1W6", "start": "00:29:52"},
    {"type": "RUNNER_PANJANG", "name": "Pepetide (G2)", "mint": "2cPZUG2S", "start": "23:07:23"},
    {"type": "RUNNER_PANJANG", "name": "FAIR",          "mint": "B3osEwi1", "start": "02:54:26"},
    {"type": "RUNNER_PANJANG", "name": "HWAN",          "mint": "rAAJXcoA", "start": "03:45:58"},
    {"type": "RUNNER_PANJANG", "name": "MEMEMAN (G3)",  "mint": "3VqLDzWc", "start": "06:48:41"}
]

print("=== MEMBEDAH POLA 0-30 DETIK: RUGPULL KILAT VS RUNNER PANJANG ===\n")

for item in tokens:
    mint = item["mint"]
    name = item["name"]
    start_str = item["start"]
    cat = item["type"]
    dt_start = datetime.strptime(start_str, "%H:%M:%S")
    
    # Ambil semua log terkait
    tok_lines = [l for l in lines if mint in l]
    
    # Kumpulkan metadata
    dev_wallet = None
    exchange = None
    initial_sol = None
    is_redeploy = False
    
    raw_events = []
    
    for l in tok_lines:
        if "Dev Wallet:" in l:
            m_dev = re.search(r"Dev Wallet:\s+([a-zA-Z0-9]+)", l)
            if m_dev: dev_wallet = m_dev.group(1)
        if "Exchange  :" in l:
            m_ex = re.search(r"Exchange\s+:\s+([a-zA-Z0-9_]+)", l)
            if m_ex: exchange = m_ex.group(1)
        if "Initial SOL:" in l:
            m_sol = re.search(r"Initial SOL:\s+([0-9\.]+)", l)
            if m_sol: initial_sol = float(m_sol.group(1))
        if "RE-DEPLOY GENERASI" in l or "Pool 2" in l:
            is_redeploy = True
            
        if "GMGN WS RAW ITEM" in l:
            m_time = re.search(r"^[A-Z][a-z]{2}\s+\d+\s+(\d+:\d+:\d+)", l)
            t_str = m_time.group(1) if m_time else ""
            m_raw = re.search(r'Raw:\s+({.*})', l)
            if m_raw:
                try:
                    ev_json = json.loads(m_raw.group(1))
                    raw_events.append((t_str, ev_json))
                except: pass

    # Hitung perilaku Whale di detik 0-15 dan 15-30
    whale_buys_0_15s = 0
    whale_sells_0_15s = 0
    whale_sell_vol_0_15s = 0.0
    
    whale_buys_15_30s = 0
    whale_sells_15_30s = 0
    whale_sell_vol_15_30s = 0.0
    
    first_sell_sec = None
    first_sell_sol = None
    
    price_0s = None
    price_15s = None
    price_30s = None
    
    for t_str, ev in raw_events:
        dt_ev = datetime.strptime(t_str, "%H:%M:%S")
        diff = (dt_ev - dt_start).total_seconds()
        if diff < -80000: diff += 86400
        elif diff > 80000: diff -= 86400
        
        e_type = ev.get("e")
        sol_vol = float(ev.get("qa", 0))
        p = float(ev.get("pu", 0))
        
        if diff <= 2 and not price_0s: price_0s = p
        if 10 <= diff <= 16 and not price_15s: price_15s = p
        if 25 <= diff <= 32 and not price_30s: price_30s = p
        
        if e_type == "sell":
            if first_sell_sec is None:
                first_sell_sec = diff
                first_sell_sol = sol_vol
                
            if 0 <= diff <= 15:
                whale_sells_0_15s += 1
                whale_sell_vol_0_15s += sol_vol
            elif 15 < diff <= 30:
                whale_sells_15_30s += 1
                whale_sell_vol_15_30s += sol_vol
        elif e_type == "buy":
            if 0 <= diff <= 15:
                whale_buys_0_15s += 1
            elif 15 < diff <= 30:
                whale_buys_15_30s += 1

    gain_15s = f"{((price_15s - price_0s)/price_0s*100):+.1f}%" if price_15s and price_0s else "N/A"
    gain_30s = f"{((price_30s - price_0s)/price_0s*100):+.1f}%" if price_30s and price_0s else "N/A"

    print(f"[{cat}] {name} (Mint: {mint}...)")
    print(f"   • Dev/Pool        : Exchange: {exchange or 'N/A'} | Initial SOL: {initial_sol} | Re-deploy: {is_redeploy}")
    print(f"   • Sell #1 Whale   : Terjadi di detik +{first_sell_sec}s sebesar {first_sell_sol} SOL")
    print(f"   • Detik 0-15s     : Whale Buy: {whale_buys_0_15s}x | Whale Sell: {whale_sells_0_15s}x (Vol: {whale_sell_vol_0_15s:.2f} SOL) | Gain 15s: {gain_15s}")
    print(f"   • Detik 15-30s    : Whale Buy: {whale_buys_15_30s}x | Whale Sell: {whale_sells_15_30s}x (Vol: {whale_sell_vol_15_30s:.2f} SOL) | Gain 30s: {gain_30s}")
    print("")
