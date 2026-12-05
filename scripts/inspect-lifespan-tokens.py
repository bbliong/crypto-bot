import subprocess
import re
from datetime import datetime

cmd = ["journalctl", "--user", "-u", "crypto-bot-wallet-follower.service", "--since", "14:00:00", "--no-pager"]
proc = subprocess.run(cmd, capture_output=True, text=True)
lines = proc.stdout.splitlines()

tokens = {}
for l in lines:
    m_buy = re.search(r"\[TARGET ACTIVITY\] BUY\s+([A-Za-z0-9_\u4e00-\u9fa5]+)\s+\(([A-Za-z0-9]{8})\.\.\.\)\s+\|\s+Tag:\s+FIRST_BUY", l)
    if m_buy:
        sym = m_buy.group(1)
        pfx = m_buy.group(2)
        m_time = re.search(r"^[A-Z][a-z]{2}\s+\d+\s+(\d+:\d+:\d+)", l)
        t_str = m_time.group(1) if m_time else ""
        if pfx not in tokens:
            tokens[pfx] = {
                "symbol": sym,
                "first_buy_time": t_str,
                "onchain_txs": 0,
                "sniper_sells": 0,
                "rug_time": None,
                "lifespan_sec": None
            }

    if "1-SECOND SNIPER GATE: BLOCKED" in l or "BLOCKED_ONCHAIN" in l or "1S SNIPER GATE: BLOCKED" in l:
        m_txs = re.search(r"On-Chain\s+(\d+)\s+txs", l)
        m_sells = re.search(r"(\d+)x\s+order\s+sell\s+sniper", l)
        for pfx in tokens:
            pfx_short = pfx[:6]
            if pfx_short in l:
                if m_txs: tokens[pfx]["onchain_txs"] = int(m_txs.group(1))
                if m_sells: tokens[pfx]["sniper_sells"] = int(m_sells.group(1))

    if "penarikan/kuras kas Dev" in l or "RemoveLiquidity" in l:
        m_rtime = re.search(r"^[A-Z][a-z]{2}\s+\d+\s+(\d+:\d+:\d+)", l)
        r_str = m_rtime.group(1) if m_rtime else ""
        for pfx, d in tokens.items():
            if not d["rug_time"] and d["first_buy_time"] and r_str >= d["first_buy_time"]:
                d["rug_time"] = r_str
                t1 = datetime.strptime(d["first_buy_time"], "%H:%M:%S")
                t2 = datetime.strptime(r_str, "%H:%M:%S")
                d["lifespan_sec"] = int((t2 - t1).total_seconds())
                break

print("=== REKAP UMUR & KONDISI TOKEN SEJAK JAM 14:00 WIB ===\n")
for pfx, d in tokens.items():
    ls_sec = d["lifespan_sec"]
    if ls_sec is not None:
        lifespan = f"{ls_sec}s ({ls_sec/60:.1f} mnt)"
    else:
        lifespan = "Masih Hidup / Belum Kuras"
    print(f"Token: {d['symbol']:10} [{pfx}] | Masuk: {d['first_buy_time']} | On-Chain 1s: {d['onchain_txs']} txs ({d['sniper_sells']} sells) | Rug: {d['rug_time']} (Umur: {lifespan})")
