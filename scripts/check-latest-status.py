import json

with open("data/dryrun-3scenarios-live.json") as f:
    sc = json.load(f)

ap_keys = [k for k in sc if k.startswith("ap_")]
print(f"{'Key':<32} | {'Name':<35} | Trades | W/L   | WinRate | Realized PnL | Open")
print("-" * 110)
for k in sorted(ap_keys):
    s = sc[k]
    pnl = s.get("realizedPnl", 0.0)
    name = s.get("name", "")[:35]
    trades = s.get("totalTrades", 0)
    w = s.get("wins", 0)
    l = s.get("losses", 0)
    wr = s.get("winRate", 0.0)
    op = len(s.get("openPositions", []))
    print(f"{k:<32} | {name:<35} | {trades:<6} | {w}/{l:<3} | {wr:>6.1f}% | ${pnl:>11.2f} | {op}")
