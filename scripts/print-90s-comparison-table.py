import json

SUPPLY = 1_000_000_000 # 1 Miliar token

with open("data/deepdive_s13_90s_analysis.json") as f:
    tokens = json.load(f)

print("="*120)
print(f"{'NO':<3} | {'TOKEN':<12} | {'STATUS':<15} | {'UMUR':<6} | {'MCAP AWAL':<11} | {'MCAP 90s':<11} | {'KENAIKAN 90s':<13} | {'WHALE TRADES 90s':<18} | {'VOL WHALE 90s':<14}")
print("="*120)

for idx, t in enumerate(tokens):
    sym = t["symbol"]
    cat = "🔴 RUGPULL" if "RUGPULL" in t["category"] else ("🟢 WINNER" if "PEMENANG" in t["category"] else "🟡 SEDANG")
    dur = f"{t['dur_total']}s"
    mc0 = f"${t['mcap0']/1e3:.1f}k"
    mc90 = f"${t['mcap_90s']/1e3:.1f}k"
    gain90 = f"+{t['mcap_gain_90s']:.1f}%"
    tr90 = f"{t['trades_90s']}x (B:{t['buys_90s']}/S:{t['sells_90s']})"
    vol90 = f"{t['net_sol_90s']:+.2f} SOL"
    print(f"{idx+1:2d} | {sym:<12} | {cat:<15} | {dur:<6} | {mc0:<11} | {mc90:<11} | {gain90:<13} | {tr90:<18} | {vol90:<14}")

print("="*120)
