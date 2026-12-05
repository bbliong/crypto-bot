import subprocess
import re
from collections import defaultdict

cmd = ['journalctl', '--user-unit=crypto-bot-wallet-follower.service', '--since=2026-11-19 22:00:00', '--no-pager']
out = subprocess.check_output(cmd, text=True, errors='ignore')

token_actions = defaultdict(lambda: {'BUY': 0, 'SELL': 0, 'total_buy_usd': 0.0, 'total_sell_usd': 0.0, 'first_seen': '', 'last_seen': '', 'txs': set()})

for l in out.splitlines():
    m = re.search(r'Event:\s+(BUY|SELL)\s+([A-Za-z0-9_\-\$]+)\s+\(\$([0-9\.]+)\)\s+\|\s+Tx:\s+([A-Za-z0-9]+)', l)
    if m:
        action, sym, usd, tx = m.group(1), m.group(2), float(m.group(3)), m.group(4)
        ts = l[:15]
        ta = token_actions[sym]
        ta[action] += 1
        ta['txs'].add(tx)
        if action == 'BUY': ta['total_buy_usd'] += usd
        if action == 'SELL': ta['total_sell_usd'] += usd
        if not ta['first_seen']: ta['first_seen'] = ts
        ta['last_seen'] = ts

print(f"{'Token':<12} | {'Unique Txs':<10} | {'Buys':<6} | {'Sells':<6} | {'Total Buy ($)':<14} | {'Total Sell ($)':<14} | {'Rentang Waktu'}")
print("-" * 95)
for sym, data in token_actions.items():
    print(f"{sym:<12} | {len(data['txs']):<10} | {data['BUY']:<6} | {data['SELL']:<6} | ${data['total_buy_usd']:<13,.2f} | ${data['total_sell_usd']:<13,.2f} | {data['first_seen']} -> {data['last_seen']}")
