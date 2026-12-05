import json, subprocess

# Kita ambil seluruh log journalctl yang mencatat harga (misal token_stat, GMGN SWAP ROUTE, TARGET ACTIVITY, DYNAMIC TOKEN WS, dll)
cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-09 00:00:00", "--grep=Price", "--no-pager"]
res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

lines = res.stdout.split("\n")
print(f"Total baris log mencatat Price: {len(lines)}")
