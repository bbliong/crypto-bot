import json
import subprocess
import re
from datetime import datetime, timezone, timedelta

wib = timezone(timedelta(hours=7))

cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-10 09:48:00", "--until=2026-11-10 10:05:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
assert proc.stdout is not None

events = []
for line in proc.stdout:
    if "Raw: " in line:
        try:
            d = json.loads(line[line.index("Raw: ") + 5:].strip())
            events.append(d)
        except: pass

ring1_mint = "CqqW58Cg9YmCAVvPWXHqngqqy9Wx9Zniev6djewFT21U"
ring2_mint = "5VPxBPm6psMeWEXZgAve4o87VdJ9f7ovJuUMsWebjikq"

evs1 = [e for e in events if e.get("a") == ring1_mint]
evs2 = [e for e in events if e.get("a") == ring2_mint]

evs1.sort(key=lambda x: (x.get("t", 0), int(x.get("si", 0) or 0)))
evs2.sort(key=lambda x: (x.get("t", 0), int(x.get("si", 0) or 0)))

def format_token_report(evs, name):
    print(f"\n=======================================================")
    print(f"🪙 {name} (Mint: {evs[0]['a'][:12]}...) | Total Ticks: {len(evs)}")
    print(f"=======================================================")
    if not evs: return
    t0 = evs[0].get("t", 0)
    dt0 = datetime.fromtimestamp(t0, wib).strftime("%H:%M:%S")
    p0 = float(evs[0].get("pu") or 0)
    whale = evs[0].get("ad")
    init_tok = float(evs[0].get("ba") or 0)
    
    # Check tags on first buy
    tts0 = evs[0].get("tts", [])
    ts0 = evs[0].get("ts", [])
    print(f"• Launch Time: {dt0} WIB")
    print(f"• Whale Wallet: {whale}")
    print(f"• Initial Deposit: {float(evs[0].get('qa') or 0):.1f} SOL ($ {float(evs[0].get('au') or 0):.2f}) @ ${p0:.8f}")
    print(f"• Token Tags (ts): {ts0}")
    print(f"• Target Tags (tts): {tts0}")
    
    print("\n📋 KRONOLOGI TICK-BY-TICK LENGKAP (0s s/d Akhir Kolam):")
    for i, e in enumerate(evs):
        dt = e.get("t", 0) - t0
        dt_str = datetime.fromtimestamp(e.get("t", 0), wib).strftime("%H:%M:%S")
        side = e.get("e").upper()
        sol = float(e.get("qa") or 0)
        usd = float(e.get("au") or 0)
        pu = float(e.get("pu") or 0)
        b = float(e.get("b") or 0)
        rem_pct = (b / init_tok * 100) if init_tok > 0 else 0
        gain = ((pu - p0) / p0) * 100
        ad = e.get("ad", "")[:8]
        tx = e.get("h", "")[:8]
        tts = e.get("tts", [])
        
        # Cek apakah ada tag bundler
        is_bundler = "bundler" in tts or "bundler" in e.get("ts", [])
        tag_str = "[BUNDLER]" if is_bundler else ""
        
        print(f"  #{i+1:2d} | +{dt:3d}s ({dt_str}) | {side:4} {sol:5.2f} SOL (${usd:7.2f}) @ ${pu:.8f} ({gain:+6.1f}%) | Sisa: {rem_pct:5.1f}% | {tag_str} w:{ad}..")

format_token_report(evs1, "RING GENERASI 1 (09:50 WIB)")
format_token_report(evs2, "RING GENERASI 2 (09:54 WIB)")
