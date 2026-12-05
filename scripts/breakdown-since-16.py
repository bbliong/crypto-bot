import subprocess
import re
import json
from datetime import datetime

# Jalankan journalctl untuk mengambil log lengkap sejak 16:00:00
cmd = ["journalctl", "--user", "-u", "crypto-bot-wallet-follower.service", "--since", "16:00:00", "--no-pager"]
res = subprocess.run(cmd, capture_output=True, text=True)
log_text = res.stdout

# Muat data dryrun-3scenarios-live.json
with open("data/dryrun-3scenarios-live.json") as f:
    dryrun_data = json.load(f)

# Koin-koin yang masuk sejak jam 16:00
target_coins = [
    {
        "symbol": "Pepetide",
        "mint_prefix": "CsvsmGM3",
        "name": "Pepetide",
        "time_approx": "16:27"
    },
    {
        "symbol": "大火箭 (Gen 1)",
        "mint_prefix": "DxRgaDFa",
        "name": "Da Huo Jian Gen 1",
        "time_approx": "17:13"
    },
    {
        "symbol": "大火箭 (Gen 2)",
        "mint_prefix": "HSyVgza2",
        "name": "Da Huo Jian Gen 2",
        "time_approx": "17:28"
    },
    {
        "symbol": "大火箭 (Gen 3)",
        "mint_prefix": "SuGPTiWZ",
        "name": "Da Huo Jian Gen 3",
        "time_approx": "17:30"
    },
    {
        "symbol": "CURVD (Gen 1)",
        "mint_prefix": "As7LtfBT",
        "name": "CURVD Gen 1",
        "time_approx": "17:49"
    },
    {
        "symbol": "CURVD (Gen 2)",
        "mint_prefix": "6RU23hjb",
        "name": "CURVD Gen 2",
        "time_approx": "17:51"
    },
    {
        "symbol": "BANK (Gen 1)",
        "mint_prefix": "BBv5ajTP",
        "name": "BANK Gen 1",
        "time_approx": "18:09"
    },
    {
        "symbol": "BANK (Gen 2)",
        "mint_prefix": "F77ybbXu",
        "name": "BANK Gen 2",
        "time_approx": "18:11"
    }
]

print("=== DETAIL BREAKDOWN SETIAP TOKEN SEJAK JAM 16:00 WIB ===\n")

for coin in target_coins:
    pfx = coin["mint_prefix"]
    sym = coin["symbol"]
    
    # Cari log terkait koin ini
    coin_logs = [line for line in log_text.splitlines() if pfx in line or coin["name"] in line or (coin["time_approx"] in line and ("SCENARIO 13" in line or "TARGET ACTIVITY" in line or "RemoveLiquidity" in line))]
    
    # 1. Whale Entry Info
    whale_entry_line = ""
    whale_sol = 0
    whale_usd = 0
    entry_time_str = ""
    for line in coin_logs:
        if "TARGET ACTIVITY] BUY" in line and "FIRST_BUY" in line:
            whale_entry_line = line
            # Timestamp log
            m_time = re.search(r"^[A-Z][a-z]{2}\s+\d+\s+(\d+:\d+:\d+)", line)
            if m_time:
                entry_time_str = m_time.group(1)
        if "Target Whale Masuk" in line and pfx in line or ("Target USD:" in line and pfx in line):
            m_sol = re.search(r"Masuk\s+(\d+(?:\.\d+)?)\s+SOL", line)
            m_usd = re.search(r"\(\$(\d+(?:\.\d+)?)\)", line)
            if m_sol: whale_sol = float(m_sol.group(1))
            if m_usd: whale_usd = float(m_usd.group(1))
    
    # 2. Detik 0-1 Cadence (Sniper sells & On-chain tx count)
    sniper_sells = 0
    sniper_buys = 0
    onchain_txs = 0
    gate_decision = "N/A"
    for line in coin_logs:
        if "1-SECOND SNIPER GATE: BLOCKED" in line or "1S SNIPER GATE: BLOCKED" in line or "1S GATE ACTIVATED" in line or "BLOCKED_ONCHAIN" in line:
            m_sells = re.search(r"(\d+)x\s+order\s+sell\s+sniper", line)
            m_txs = re.search(r"On-Chain\s+(\d+)\s+txs", line)
            if m_sells: sniper_sells = int(m_sells.group(1))
            if m_txs: onchain_txs = int(m_txs.group(1))
            if "BLOCKED" in line: gate_decision = "BLOCKED (BATAL BUY)"
            elif "PASSED" in line: gate_decision = "PASSED (EKSEKUSI BUY)"
        if "BLOCKED_ONCHAIN_SNIPER_BARRAGE" in line:
            m_txs2 = re.search(r"(\d+)\s+txs\s+on-chain", line)
            if m_txs2: onchain_txs = int(m_txs2.group(1))
            gate_decision = "BLOCKED (ON-CHAIN BARRAGE)"
        if "Terdeteksi" in line and "sniper sell di 1s pertama" in line:
            m_beta_sells = re.search(r"Terdeteksi\s+(\d+)x\s+order\s+sell\s+sniper", line)
            if m_beta_sells: sniper_sells = int(m_beta_sells.group(1))
        if "Terdeteksi" in line and "transaksi di pool dlm 1s pertama" in line:
            m_beta_txs = re.search(r"Terdeteksi\s+(\d+)\s+transaksi", line)
            if m_beta_txs: onchain_txs = int(m_beta_txs.group(1))

    # 3. Rugpull / RemoveLiquidity Info
    rug_time_str = ""
    rug_duration_sec = None
    for line in log_text.splitlines():
        if ("RemoveLiquidity" in line or "penarikan/kuras kas Dev" in line) and (pfx in line or (coin["time_approx"][:2] in line and line > (whale_entry_line or ""))):
            m_rtime = re.search(r"^[A-Z][a-z]{2}\s+\d+\s+(\d+:\d+:\d+)", line)
            if m_rtime and not rug_time_str:
                rug_time_str = m_rtime.group(1)
                break
    
    # 4. Ambil performa tiap skenario dari data dryrun
    sc_results = {}
    for sc_k in ["s13", "s13_5", "s13_alpha", "s13_beta", "s13_alpha_1", "s13_beta_1"]:
        sc = dryrun_data.get(sc_k, {})
        trades = [t for t in sc.get("closedTrades", []) if pfx in t.get("mint", "")]
        events = [e for e in sc.get("recentEvents", []) if pfx in e.get("mint", "")]
        total_pnl = sum(t.get("realizedPnlUsd", 0) for t in trades)
        sc_results[sc_k] = {
            "trades_count": len(trades),
            "pnl": total_pnl,
            "trades": trades,
            "events": events
        }

    print(f"━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━")
    print(f"🪙 TOKEN: {sym} (Mint: {pfx}...)")
    print(f"⏰ Whale Masuk   : {entry_time_str or coin['time_approx']} WIB | Amount: {whale_sol} SOL (${whale_usd})")
    print(f"🎯 Cadence Detik 0-1:")
    print(f"   • On-chain Txs: {onchain_txs} txs dlm 1s")
    print(f"   • Sniper Sells: {sniper_sells}x sell dlm 1s")
    print(f"   • Keputusan Gate 1s: {gate_decision}")
    print(f"💀 Waktu Rugpull : {rug_time_str or 'Dalam rentang menit berikutnya'}")
    print(f"📊 Hasil Skenario 13 Series:")
    
    # Cetak ringkas hasil
    # S13 Pingpong
    s13_info = sc_results["s13"]
    print(f"   • S13 (Ping-Pong Scalper) : {s13_info['trades_count']} trade | PnL: ${s13_info['pnl']:+.2f}")
    # S13.5 Adaptive
    s13_5_info = sc_results["s13_5"]
    print(f"   • S13.5 (Adaptive Runner) : {s13_5_info['trades_count']} trade | PnL: ${s13_5_info['pnl']:+.2f}")
    # S13-Alpha
    s13_a = sc_results["s13_alpha"]
    a_action = s13_a["events"][0]["reason"] if s13_a["events"] else "Standby / Blocked"
    print(f"   • S13-Alpha (Sniper Gate) : {s13_a['trades_count']} trade | PnL: $0.00 | Status: {a_action}")
    # S13-Beta
    s13_b = sc_results["s13_beta"]
    b_pnl = f"${s13_b['pnl']:+.2f}" if s13_b["trades_count"] > 0 else "$0.00"
    b_exit = s13_b["trades"][0]["exitReason"] if s13_b["trades"] else (s13_b["events"][0]["reason"] if s13_b["events"] else "N/A")
    print(f"   • S13-Beta (Instant Panic): {s13_b['trades_count']} trade | PnL: {b_pnl} | Aksi: {b_exit[:60]}...")
    # S13-Alpha-1
    s13_a1 = sc_results["s13_alpha_1"]
    a1_action = s13_a1["events"][0]["reason"] if s13_a1["events"] else "Standby / Blocked"
    print(f"   • S13-Alpha-1 (Wave Rider): {s13_a1['trades_count']} trade | PnL: $0.00 | Status: {a1_action}")
    # S13-Beta-1
    s13_b1 = sc_results["s13_beta_1"]
    b1_pnl = f"${s13_b1['pnl']:+.2f}" if s13_b1["trades_count"] > 0 else "$0.00"
    b1_exit = s13_b1["trades"][0]["exitReason"] if s13_b1["trades"] else (s13_b1["events"][0]["reason"] if s13_b1["events"] else "N/A")
    print(f"   • S13-Beta-1 (Wave Rider) : {s13_b1['trades_count']} trade | PnL: {b1_pnl} | Aksi: {b1_exit[:60]}...")
    print("")
