import subprocess
import re
import json

cmd = ["journalctl", "--user", "-u", "crypto-bot-wallet-follower.service", "--since", "2026-11-09 16:00:00", "--no-pager"]
proc = subprocess.run(cmd, capture_output=True, text=True)
lines = proc.stdout.splitlines()

tokens = [
    # Quick Rugpulls (< 1 min)
    {"type": "RUGPULL_KILAT", "name": "CURVD (G1)", "mint": "As7LtfBT"},
    {"type": "RUGPULL_KILAT", "name": "CURVD (G2)", "mint": "6RU23hjb"},
    {"type": "RUGPULL_KILAT", "name": "BANK (G1)",  "mint": "BBv5ajTP"},
    {"type": "RUGPULL_KILAT", "name": "大火箭 (G2)", "mint": "HSyVgza2"},
    {"type": "RUGPULL_KILAT", "name": "大火箭 (G3)", "mint": "SuGPTiWZ"},
    
    # Runners (> 15 min)
    {"type": "RUNNER_PANJANG", "name": "BMT (G2)",      "mint": "5an3J1W6"},
    {"type": "RUNNER_PANJANG", "name": "Pepetide (G2)", "mint": "2cPZUG2S"},
    {"type": "RUNNER_PANJANG", "name": "FAIR",          "mint": "B3osEwi1"},
    {"type": "RUNNER_PANJANG", "name": "HWAN",          "mint": "rAAJXcoA"},
    {"type": "RUNNER_PANJANG", "name": "MEMEMAN (G3)",  "mint": "3VqLDzWc"}
]

print("=== MEMBEDAH DEV WALLET & POOL PLATFORM ===\n")

for item in tokens:
    mint = item["mint"]
    name = item["name"]
    cat = item["type"]
    
    dev_wallet = None
    funding_wallet = None
    pair_addr = None
    platform = None
    init_sol = None
    
    for l in lines:
        if mint in l:
            m_dev = re.search(r"Dev=([a-zA-Z0-9]+)", l) or re.search(r"Dev Wallet:\s+([a-zA-Z0-9]+)", l)
            if m_dev: dev_wallet = m_dev.group(1)
            
            m_fund = re.search(r"Funding=([a-zA-Z0-9]+)", l)
            if m_fund: funding_wallet = m_fund.group(1)
            
            m_pair = re.search(r"Pair=([a-zA-Z0-9]+)", l) or re.search(r"Pool:\s+([a-zA-Z0-9]+)", l)
            if m_pair: pair_addr = m_pair.group(1)
            
            m_plat = re.search(r"Platform\s+:\s+([a-zA-Z0-9_]+)", l) or re.search(r"Exchange\s+:\s+([a-zA-Z0-9_]+)", l)
            if m_plat: platform = m_plat.group(1)
            
            m_sol = re.search(r"Initial SOL:\s+([0-9\.]+)", l)
            if m_sol: init_sol = float(m_sol.group(1))

    print(f"[{cat}] {name}")
    print(f"   • Dev Wallet    : {dev_wallet}")
    print(f"   • Funding Wallet: {funding_wallet}")
    print(f"   • Platform      : {platform}")
    print(f"   • Pair Pool     : {pair_addr}")
    print(f"   • Initial SOL   : {init_sol}")
    print("")
