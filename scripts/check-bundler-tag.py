import json
import subprocess
import re

cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-10 09:48:00", "--until=2026-11-10 10:15:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
assert proc.stdout is not None

lines = proc.stdout.read().splitlines()

for l in lines:
    if "Raw:" in l and "RING" in l:
        m = re.search(r"Raw:\s+({.*})", l)
        if m:
            d = json.loads(m.group(1))
            tts = d.get("tts", [])
            ts = d.get("ts", [])
            if "bundler" in tts or "bundler" in ts:
                print(f"[{d.get('t')}] Mint: {d.get('a')[:8]}.. | Event: {d.get('e')} | ts: {ts} | tts: {tts} | wallet: {d.get('ad')[:8]}..")
