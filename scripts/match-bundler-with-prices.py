import json
import urllib.request
from datetime import datetime, timezone, timedelta

wib = timezone(timedelta(hours=7))

# 1. Ambil data bundler samples
with open("data/research-bundler-timeseries.jsonl") as f:
    samples = [json.loads(l) for l in f if "EWL4uM8k" in l]

# 2. Ambil klines/bars dari Dexscreener jika ada
pair = "5ZqtRSXYTVRhUbJ6LJKTn1yfDXa95rqCLsBofxCkwcsH"
url = f"https://api.dexscreener.com/latest/dex/pairs/solana/{pair}"
req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
try:
    with urllib.request.urlopen(req) as resp:
        d = json.loads(resp.read().decode())
        p = d.get("pair", {})
        print("Pair Dexscreener:", p.get("baseToken", {}).get("symbol"), "Price:", p.get("priceUsd"), "MCap:", p.get("marketCap"))
except Exception as e:
    print("Error fetching pair:", e)

# 3. Ambil seluruh trade dari journalctl
import subprocess
cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-10 15:53:20", "--until=2026-11-10 16:12:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

trades = []
for line in proc.stdout:
    if "EWL4uM8k" in line and "Raw: " in line:
        try:
            d = json.loads(line[line.index("Raw: ") + 5:].strip())
            trades.append(d)
        except: pass

trades.sort(key=lambda x: (x.get("t", 0), int(x.get("si", 0) or 0)))
print(f"Total trades parsed: {len(trades)}")

# Ambil harga awal Genesis
p0 = float(trades[0].get("pu") or 0) if trades else 0.00003666
print(f"P0 (Genesis Entry Whale): ${p0:.8f}")

def get_closest_price(timestamp_sec):
    # Cari trade dengan timestamp terdekat sebelum atau sama dengan timestamp_sec
    candidates = [t for t in trades if t.get("t", 0) <= timestamp_sec]
    if candidates:
        return float(candidates[-1].get("pu") or 0)
    if trades:
        return float(trades[0].get("pu") or 0)
    return 0.0

# Print per Milestone penting
milestones = [0, 10, 20, 26, 32, 40, 60, 90, 120, 150, 180, 210, 240, 270, 300, 480, 600, 780]

print("\n" + "="*115)
print(f"{'USIA':<8} | {'JAM (WIB)':<14} | {'HARGA (USD)':<16} | {'GAIN vs P0':<12} | {'BUNDLER %':<10} | {'HOLDERS':<8} | {'MARKET CAP EST':<14} | {'CATATAN'}")
print("="*115)

for s in samples:
    age = s.get("ageSeconds")
    if age in milestones:
        t_sec = int(s.get("timestamp") / 1000)
        dt_str = datetime.fromtimestamp(t_sec, wib).strftime("%H:%M:%S")
        bp = s.get("bundlerPct")
        holders = s.get("holders")
        
        # Ambil harga terdekat saat detik tersebut
        p = get_closest_price(t_sec)
        gain_pct = ((p - p0) / p0 * 100) if p0 > 0 else 0
        mcap_est = p * 1_000_000_000 # 1 Miliar suplai koin Solana
        
        note = ""
        if age == 0: note = "Whale masuk 30 SOL ($2.573)"
        elif age == 26: note = "Whale banting 17.12 SOL (Dip -29%)"
        elif age == 32: note = "Bundler pertama terdeteksi (0.26%)"
        elif age == 60: note = "Harga mulai rebound (+42%)"
        elif age == 150: note = "Bundler lompat 6.76%, terbang!"
        elif age == 300: note = "Ritel berduyun-duyun masuk"
        elif age >= 480 and bp > 10: note = "Puncak Pompa Multi-Bagger"
        
        print(f"+{age:3d}s    | {dt_str} WIB  | ${p:.8f}     | {gain_pct:+8.1f}%   | {bp:6.2f}%    | {holders:5d}  | ${mcap_est:10.1f}   | {note}")
