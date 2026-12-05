import subprocess
import json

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
        m_mint = l.split("[")[1].split("...")[0]
        curr["sym"] = m_sym
        curr["mint"] = m_mint
    if "MCap: $" in l:
        try:
            curr["mcap"] = float(l.split("MCap: $")[1].split(" |")[0])
        except: curr["mcap"] = 0
    if "Liq: $" in l:
        try:
            curr["liq"] = float(l.split("Liq: $")[1])
        except: curr["liq"] = 0
    if "bundler_rate:" in l:
        try:
            curr["bundler"] = float(l.split("bundler_rate: ")[1].split(" ")[0].replace("}", ""))
        except: curr["bundler"] = 0
    if "holders:" in l:
        try:
            curr["holders"] = int(l.split("holders: ")[1].split(",")[0])
        except: curr["holders"] = 0

if curr.get("sym"): tokens.append(curr)

print("="*105)
print("🔬 ANALISIS KHUSUS DEV SERIAL (7NugrjJs... & DbVza4wb...): BUNDLER VS HASIL AKHIR")
print("="*105)

# Cek distribusi koin rugpull vs koin runner
print(f"{'TOKEN & MINT':<20} | {'BUNDLER %':<12} | {'HOLDERS':<10} | {'MCAP':<15} | {'STATUS'}")
print("-" * 105)

for t in tokens:
    b_pct = t["bundler"] * 100
    mcap = t["mcap"]
    holders = t["holders"]
    
    # Kriteria mati kilat: holders < 200 dan mcap < $1,500
    if holders < 200 and mcap < 1500:
        cat = "🔴 RUGPULL KILAT (< 1m)"
    elif holders >= 500 or mcap >= 5000:
        cat = "🟢 RUNNER / MAIN POOL"
    else:
        cat = "🟡 SEDANG"
        
    print(f"{t['sym']:<10} [{t['mint']}] | {b_pct:6.2f}%    | {holders:<10} | ${mcap:12.1f}  | {cat}")
