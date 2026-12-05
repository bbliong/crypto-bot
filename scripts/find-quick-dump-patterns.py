import subprocess
import re
import json
from datetime import datetime

cmd = ["journalctl", "--user", "-u", "crypto-bot-wallet-follower.service", "--since", "2026-11-09 16:00:00", "--no-pager"]
proc = subprocess.run(cmd, capture_output=True, text=True)
lines = proc.stdout.splitlines()

# Cari semua First Buy dari Target Whale
first_buys = []
for idx, l in enumerate(lines):
    if "[TARGET ACTIVITY] BUY" in l and "FIRST_BUY" in l:
        m_time = re.search(r"^[A-Z][a-z]{2}\s+\d+\s+(\d+:\d+:\d+)", l)
        t_str = m_time.group(1) if m_time else ""
        m_tok = re.search(r"BUY\s+([A-Za-z0-9_\u4e00-\u9fa5]+)\s+\(([A-Za-z0-9]+)\.\.\.\)", l)
        if m_tok:
            sym = m_tok.group(1)
            mint = m_tok.group(2)
            first_buys.append({"time": t_str, "symbol": sym, "mint": mint, "line_idx": idx})

print(f"Total First Buys terdeteksi sejak jam 16:00: {len(first_buys)}\n")

tokens_profile = []

for fb in first_buys:
    mint = fb["mint"]
    sym = fb["symbol"]
    t_start = datetime.strptime(fb["time"], "%H:%M:%S")
    
    # Ambil 500 baris ke depan dari line_idx
    chunk = lines[fb["line_idx"]:fb["line_idx"]+1000]
    
    whale_events = []
    
    for l in chunk:
        if mint in l and "GMGN WS RAW ITEM" in l:
            m_time = re.search(r"^[A-Z][a-z]{2}\s+\d+\s+(\d+:\d+:\d+)", l)
            t_str = m_time.group(1) if m_time else ""
            m_raw = re.search(r'Raw:\s+({.*})', l)
            if m_raw:
                try:
                    ev_json = json.loads(m_raw.group(1))
                    if ev_json.get("m") == "3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34":
                        whale_events.append((t_str, ev_json))
                except: pass

    # Hitung kapan Whale dump > 15 SOL (Dump Fatal)
    fatal_dump_sec = None
    fatal_dump_sol = 0
    total_whale_events_first_60s = 0
    whale_buys_first_30s = 0
    whale_sells_first_30s = 0
    whale_sells_streak_first_30s = 0
    current_streak = 0
    max_streak_30s = 0
    
    for t_str, ev in whale_events:
        t_ev = datetime.strptime(t_str, "%H:%M:%S")
        diff = (t_ev - t_start).total_seconds()
        if diff < -80000: diff += 86400
        elif diff > 80000: diff -= 86400
        
        if diff <= 60: total_whale_events_first_60s += 1
        
        e_type = ev.get("e")
        sol_vol = float(ev.get("qa", 0))
        
        if e_type == "sell" and sol_vol >= 15.0 and fatal_dump_sec is None and diff > 0:
            fatal_dump_sec = diff
            fatal_dump_sol = sol_vol
            
        if diff <= 30:
            if e_type == "buy":
                whale_buys_first_30s += 1
                current_streak = 0
            elif e_type == "sell":
                whale_sells_first_30s += 1
                current_streak += 1
                if current_streak > max_streak_30s:
                    max_streak_30s = current_streak

    is_quick_dump = fatal_dump_sec is not None and fatal_dump_sec <= 60
    category = "🔴 DUMP < 1 MENIT" if is_quick_dump else "🟢 RUNNER / TAHAN LAMA"
    
    tokens_profile.append({
        "symbol": sym,
        "mint": mint,
        "time": fb["time"],
        "category": category,
        "fatal_dump_sec": fatal_dump_sec,
        "fatal_dump_sol": fatal_dump_sol,
        "buys_30s": whale_buys_first_30s,
        "sells_30s": whale_sells_first_30s,
        "max_sell_streak_30s": max_streak_30s,
        "total_ev_60s": total_whale_events_first_60s
    })

print("="*105)
print(f"{'WAKTU':8} | {'TOKEN':10} | {'STATUS':22} | {'BUYS 30s':8} | {'SELLS 30s':9} | {'STREAK 30s':10} | {'FATAL DUMP (>15 SOL)'}")
print("="*105)
for p in tokens_profile:
    dump_str = f"+{p['fatal_dump_sec']:.0f}s ({p['fatal_dump_sol']:.1f} SOL)" if p['fatal_dump_sec'] else "TIDAK DUMP (>15 SOL)"
    print(f"{p['time']:8} | {p['symbol']:10} | {p['category']:22} | {p['buys_30s']:8} | {p['sells_30s']:9} | {p['max_sell_streak_30s']:10} | {dump_str}")
print("="*105)
