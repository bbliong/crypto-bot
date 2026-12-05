import subprocess
import re
import json
from datetime import datetime

# Ambil log journalctl sejak kemarin jam 16:00
cmd = ["journalctl", "--user", "-u", "crypto-bot-wallet-follower.service", "--since", "2026-11-09 16:00:00", "--no-pager"]
proc = subprocess.run(cmd, capture_output=True, text=True)
all_lines = proc.stdout.splitlines()

print(f"Total lines: {len(all_lines)}")

# Mari kita periksa log WS RAW ITEM untuk token kemarin sore vs semalam
# GMGN WS RAW ITEM berisi event buy dan sell asli dari WebSocket!
target_tokens = [
    {"name": "大火箭 (G2 - Kemarin Sore)", "mint": "HSyVgza2", "start": "17:28:09"},
    {"name": "BANK (G1 - Kemarin Sore)",  "mint": "BBv5ajTP", "start": "18:09:22"},
    {"name": "BMT (G2 - Semalam)",        "mint": "5an3J1W6", "start": "00:29:52"},
    {"name": "Pepetide (G2 - Semalam)",   "mint": "2cPZUG2S", "start": "23:07:23"}
]

for tok in target_tokens:
    mint = tok["mint"]
    name = tok["name"]
    start_str = tok["start"]
    dt_start = datetime.strptime(start_str, "%H:%M:%S")
    
    # Cari semua event WS RAW ITEM
    raw_events = []
    for l in all_lines:
        if mint in l and "GMGN WS RAW ITEM" in l:
            m_time = re.search(r"^[A-Z][a-z]{2}\s+\d+\s+(\d+:\d+:\d+)", l)
            t_str = m_time.group(1) if m_time else ""
            
            # parse json raw
            m_raw = re.search(r'Raw:\s+({.*})', l)
            if m_raw:
                try:
                    ev_json = json.loads(m_raw.group(1))
                    raw_events.append((t_str, ev_json))
                except: pass
                
    print(f"\n=======================================================")
    print(f"🪙 {name} [{mint}] (Start: {start_str} WIB)")
    print(f"   Total WS Raw Events ditemukan: {len(raw_events)}")
    
    # Analisis 10 event pertama
    print(f"   📋 10 Event Pertama:")
    for idx, (t_str, ev) in enumerate(raw_events[:10], 1):
        dt_ev = datetime.strptime(t_str, "%H:%M:%S")
        diff = (dt_ev - dt_start).total_seconds()
        if diff < -80000: diff += 86400
        elif diff > 80000: diff -= 86400
        
        event_type = ev.get("e", "unknown")
        maker = ev.get("m", "")
        is_whale = (maker == "3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34")
        actor_label = "🐋 TARGET WHALE" if is_whale else f"🤖 BOT/MEV ({maker[:8]}...)"
        amount_tokens = float(ev.get("ba", 0))
        sol_vol = float(ev.get("qa", 0))
        usd_vol = float(ev.get("au", 0))
        price = float(ev.get("pu", 0))
        
        print(f"      [#{idx}] +{diff:4.1f}s ({t_str}) | {event_type.upper():4} | {actor_label:20} | SOL: {sol_vol:6.2f} (${usd_vol:6.1f}) | Price: ${price:.8f}")
