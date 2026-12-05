import subprocess
import re
import json
from datetime import datetime, timezone, timedelta

wib = timezone(timedelta(hours=7))

cmd = ['journalctl', '--user', '-u', 'crypto-bot-wallet-follower.service', '--since', '2026-11-09 16:25:00', '--until', '2026-11-09 17:30:00', '--no-pager']
proc = subprocess.run(cmd, capture_output=True, text=True)

target = 'CsvsmGM3'
events = []
for l in proc.stdout.splitlines():
    if target in l and 'GMGN WS RAW ITEM' in l:
        m_raw = re.search(r'Raw:\s+({.*})', l)
        if m_raw:
            try:
                data = json.loads(m_raw.group(1))
                events.append(data)
            except:
                pass

print(f"Total events for {target}: {len(events)}")

events.sort(key=lambda x: (x.get('t', 0), int(x.get('si', 0) or 0)))

t0 = events[0].get('t', 0) if events else 0
dt_t0 = datetime.fromtimestamp(t0, wib).strftime("%H:%M:%S")
print(f"Start timestamp: {t0} ({dt_t0} WIB)")

sells = [e for e in events if e.get('e') == 'sell']
buys = [e for e in events if e.get('e') == 'buy']
print(f"Total Buys: {len(buys)}, Total Sells: {len(sells)}")

max_p = 0.0
max_p_ev = None
for e in events:
    p = float(e.get('pu', 0) or 0)
    if p > max_p:
        max_p = p
        max_p_ev = e

t_max = max_p_ev.get('t', 0)
dt_max = datetime.fromtimestamp(t_max, wib).strftime('%H:%M:%S')
gain_max = ((max_p - float(events[0].get('pu', 0))) / float(events[0].get('pu', 0))) * 100
print(f"\n🏆 HARGA TERTINGGI: ${max_p:.8f} pada jam {dt_max} WIB (+{t_max - t0}s dari awal / +{(t_max - t0)/60:.1f} menit, Gain: +{gain_max:.1f}%)")
print(f"   Tx Max: {max_p_ev.get('h')}")

print("\n--- DETEKSI ORDER JUAL BESAR / DUMP (>= 3 SOL) ---")
for s in sells:
    qa = float(s.get('qa', 0) or 0)
    ba = float(s.get('ba', 0) or 0)
    b = float(s.get('b', 0) or 0)
    pu = float(s.get('pu', 0) or 0)
    t = s.get('t', 0)
    dt_str = datetime.fromtimestamp(t, wib).strftime('%H:%M:%S')
    if qa >= 3.0:
        print(f"🚨 DUMP: {dt_str} WIB (+{t - t0}s) | SELL {qa:.2f} SOL ({ba:,.0f} token) @ ${pu:.8f} | Sisa: {b:,.0f} token | tx: {s.get('h')}")

print("\n--- 10 TRANSAKSI TERAKHIR SEBELUM TOKEN MATI ---")
for e in events[-10:]:
    t = e.get('t', 0)
    dt_str = datetime.fromtimestamp(t, wib).strftime('%H:%M:%S')
    qa = float(e.get('qa', 0) or 0)
    b = float(e.get('b', 0) or 0)
    pu = float(e.get('pu', 0) or 0)
    e_type = e.get('e', '').upper()
    print(f"  {dt_str} WIB (+{t - t0:4d}s) | {e_type:4} {qa:6.2f} SOL @ ${pu:.8f} | Sisa Token Whale: {b:,.0f}")
