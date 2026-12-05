import subprocess
import re
from datetime import datetime, timezone, timedelta

wib = timezone(timedelta(hours=7))

cmd = ['journalctl', '--user-unit=crypto-bot-wallet-follower.service', '--since=2026-11-20 04:00:00', '--no-pager']
out = subprocess.check_output(cmd, text=True, errors='ignore')

# Track token generation deployments
gen_events = []
for line in out.splitlines():
    if "Token FIONA (GEN" in line or "DITEMUKAN TOKEN RE-DEPLOY GENERASI" in line or "ENTRY!" in line or "REJECT" in line:
        gen_events.append(line.strip())

print(f"Total key events for FIONA: {len(gen_events)}")
for e in gen_events[:40]:
    print("  ", e)
