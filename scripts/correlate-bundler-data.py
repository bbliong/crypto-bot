import subprocess
import json

# Ekstrak data dari dev tokens yang sudah diambil
# Jalankan query ke 2 dev utama untuk mendapatkan semua tokens
cmd = ["node", "scripts/inspect-gmgn-dev-tokens-cdp.mjs"]
proc = subprocess.run(cmd, capture_output=True, text=True)
lines = proc.stdout.splitlines()

# Parse token dan metrics
tokens = []
curr = {}
for l in lines:
    if "Token: " in l:
        if curr.get("sym"): tokens.append(curr)
        curr = {}
        m_sym = l.split("Token: ")[1].split(" [")[0]
        curr["sym"] = m_sym
    if "MCap: $" in l:
        try:
            curr["mcap"] = float(l.split("MCap: $")[1].split(" |")[0])
        except: curr["mcap"] = 0
    if "bundler_rate:" in l:
        try:
            curr["bundler"] = float(l.split("bundler_rate: ")[1].split(" ")[0].replace("}", ""))
        except: curr["bundler"] = 0
    if "holders:" in l:
        try:
            curr["holders"] = int(l.split("holders: ")[1].split(",")[0])
        except: curr["holders"] = 0

if curr.get("sym"): tokens.append(curr)

print("="*95)
print(f"{'SIMBOL':<12} | {'BUNDLER RATE':<16} | {'HOLDERS':<10} | {'PEAK MCAP':<15} | {'STATUS KOIN'}")
print("="*95)

rugs_under_10 = 0
rugs_over_10 = 0
winners_under_10 = 0
winners_over_10 = 0

for t in tokens:
    b = t.get("bundler", 0) * 100
    mcap = t.get("mcap", 0)
    holders = t.get("holders", 0)
    sym = t.get("sym", "")
    
    # Koin rugpull biasanya MCap hancur < $1,000 dan holders sedikit (< 150)
    # Koin runner MCap > $5,000 dan holders ramai (> 500)
    is_rug = (mcap < 1500 and holders < 200)
    is_winner = (mcap >= 5000 or holders >= 600)
    
    if is_rug:
        status = "🔴 RUGPULL KILAT"
        if b < 10.0: rugs_under_10 += 1
        else: rugs_over_10 += 1
    elif is_winner:
        status = "🟢 RUNNER / WINNER"
        if b >= 10.0: winners_over_10 += 1
        else: winners_under_10 += 1
    else:
        status = "🟡 SEDANG"
        
    print(f"{sym:<12} | {b:5.2f}%          | {holders:<10} | ${mcap:12.1f}  | {status}")

print("="*95)
print("📊 BUKTI STATISTIK NYATA DARI SELURUH DATA GMGN:")
print(f"• Koin RUGPULL dengan Bundler < 10% : {rugs_under_10} koin")
print(f"• Koin RUGPULL dengan Bundler >= 10%: {rugs_over_10} koin")
print(f"• Koin RUNNER dengan Bundler >= 10% : {winners_over_10} koin")
print(f"• Koin RUNNER dengan Bundler < 10%  : {winners_under_10} koin")
print("="*95)
