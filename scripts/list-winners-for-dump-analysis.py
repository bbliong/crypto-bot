import json, subprocess

# Kita ambil data seluruh token pemenang dari data/s13_overnight_tokens.json atau data/all_winners_tick_breakdown.json
with open("data/all_winners_tick_breakdown.json") as f:
    winners = json.load(f)

print(f"Total Token Pemenang yang akan dianalisis anatomi dump-nya: {len(winners)}")
for w in winners:
    print(f"  • {w['symbol']:<18} | Pool: {w['pool']}")
