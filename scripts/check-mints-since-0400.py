import urllib.request
import json
import time
from datetime import datetime, timezone, timedelta

wib = timezone(timedelta(hours=7))
wallet = "3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34"
rpc_url = "https://api.mainnet-beta.solana.com"

# Check token mints from journalctl since 04:00 WIB
import subprocess, re
cmd = ['journalctl', '--user-unit=crypto-bot-wallet-follower.service', '--since=2026-11-20 04:00:00', '--no-pager']
out = subprocess.check_output(cmd, text=True, errors='ignore')

# Find all Mints mentioned
mints = set(re.findall(r'Token\s+([A-Za-z0-9_\-\$]+)\s+\[([A-Za-z0-9]{32,44})\]', out))
mints_activity = set(re.findall(r'\[TARGET ACTIVITY\]\s+(?:BUY|SELL)\s+([A-Za-z0-9_\-\$]+)\s+\(([A-Za-z0-9]{6,12})\.\.\.\)', out))
dom_symbols = set(re.findall(r'Event:\s+(?:BUY|SELL)\s+([A-Za-z0-9_\-\$]+)', out))

print("Token/Simbol yang muncul sejak jam 04:00 WIB:")
print("  Mints:", mints)
print("  Target Activity:", mints_activity)
print("  DOM Symbols:", dom_symbols)
