import subprocess
import json
import re

cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-10 09:48:00", "--until=2026-11-10 10:15:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
assert proc.stdout is not None

lines = proc.stdout.read().splitlines()

for l in lines:
    if "FIRST_BUY" in l or ("buy" in l and "qa" in l):
        m = re.search(r"Raw:\s+({.*})", l)
        if m:
            d = json.loads(m.group(1))
            qa = float(d.get("qa") or 0)
            if qa >= 20.0:
                print(f"Mint: {d.get('a')[:8]}.. | Symbol: {d.get('bs')} | Event: {d.get('e')}")
                print(f"Keys available in WS item: {list(d.keys())}")
                # Check if any bundler field is inside WS raw item
                bundler_in_ws = {k: v for k, v in d.items() if any(x in k.lower() for x in ["bundle", "rat", "snip", "rate"])}
                print(f"Bundler fields in WS raw item: {bundler_in_ws}")
                print(f"Tags in WS: ts={d.get('ts')}, tts={d.get('tts')}\n")
                break
