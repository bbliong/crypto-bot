import subprocess
import re
from datetime import datetime

# Ambil log khusus untuk token Pepetide (2cPZUG2S)
cmd = ["journalctl", "--user", "-u", "crypto-bot-wallet-follower.service", "--since", "2026-11-09 23:07:00", "--until", "2026-11-09 23:55:00", "--no-pager"]
proc = subprocess.run(cmd, capture_output=True, text=True)
lines = proc.stdout.splitlines()

pepe_mint = "2cPZUG2S"
mint_lines = [l for l in lines if pepe_mint in l]

print(f"Total lines for Pepetide: {len(mint_lines)}")

events = []
for l in mint_lines:
    m_time = re.search(r"^[A-Z][a-z]{2}\s+\d+\s+(\d+:\d+:\d+)", l)
    t_str = m_time.group(1) if m_time else ""
    m_p = re.search(r"Price:\s+\$([0-9\.]+)", l)
    m_pu = re.search(r'"pu":"([0-9\.]+)"', l)
    p_val = float(m_p.group(1)) if m_p else (float(m_pu.group(1)) if m_pu else None)
    
    act = "TICK"
    if "FIRST_BUY" in l: act = "WHALE_FIRST_BUY"
    elif "BUY_MORE" in l: act = "WHALE_BUY_MORE"
    elif "PARTIAL_SELL" in l: act = "WHALE_PARTIAL_SELL"
    elif "SELL_ALL" in l: act = "WHALE_SELL_ALL"
    elif "RemoveLiquidity" in l or "penarikan/kuras" in l: act = "DEV_REMOVE_LIQUIDITY"
    
    if p_val or act != "TICK":
        events.append((t_str, act, p_val, l))

print("=== SAMPLE TIMELINE PEPETIDE (2cPZUG2S) ===")
# Cetak 10 detik pertama, lalu setiap 1 menit
t0 = None
for t_str, act, p, l in events:
    if not t0:
        t0 = datetime.strptime(t_str, "%H:%M:%S")
    dt = (datetime.strptime(t_str, "%H:%M:%S") - t0).total_seconds()
    
    if dt <= 15 or dt % 60 < 2 or act.startswith("WHALE") or act.startswith("DEV"):
        p_str = f"${p:.8f}" if p else "-"
        gain = f"{((p - 0.00003955)/0.00003955)*100:+.1f}%" if p else "-"
        print(f"+{dt:4.0f}s ({t_str}) | {act:20} | Price: {p_str} ({gain})")
