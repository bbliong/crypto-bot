import subprocess
import re

cmd = ['journalctl', '--user-unit=crypto-bot-wallet-follower.service', '--since=2026-11-20 04:00:00', '--no-pager']
out = subprocess.check_output(cmd, text=True, errors='ignore')

# Split by blocks or find first buy blocks
blocks = out.split("[TARGET ACTIVITY] BUY ")
print(f"Total Target Buy blocks: {len(blocks) - 1}")

pools = []
for b in blocks[1:]:
    header = b.splitlines()[0]
    m = re.search(r'([A-Za-z0-9_\-\$]+)\s+\(([A-Za-z0-9]{6,12})\.\.\.\)', header)
    if not m: continue
    sym, mint_short = m.group(1), m.group(2)
    is_first = "FIRST_BUY" in b[:200]
    
    usd_m = re.search(r'Target USD:\s*\$([0-9\.]+)', b[:300])
    usd = float(usd_m.group(1)) if usd_m else 0.0
    
    pools.append({
        'sym': sym,
        'mint': mint_short,
        'is_first': is_first,
        'usd': usd
    })

print(f"Total Parsed Target Buys: {len(pools)}")
first_buys = [p for p in pools if p['is_first']]
print(f"Total FIRST BUYS (New Pools): {len(first_buys)}")
for i, p in enumerate(first_buys, 1):
    print(f"#{i} | Mint: {p['mint']}... | Sym: {p['sym']} | USD: ${p['usd']:,.0f}")
