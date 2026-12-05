import json
import subprocess
import re

cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-08 00:00:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
assert proc.stdout is not None

lines = proc.stdout.read().splitlines()

winners = ["FUr5mtyC", "FKNUUwT5", "Es3DeJ3B", "BxuQDpS3", "4viip4K7", "4d9vyC8y", "PEY1xp5F", "AkSM8h6z", "AsSsfuPL"]
rugs = ["3J5CAHt7", "D43Sn8ye", "6KgghXcN", "F34sSRVs", "CqqW58Cg", "5VPxBPm6", "As7LtfBT", "BBv5ajTP"]

print("=== CEK TAG 'BUNDLER' PADA FIRST BUY WINNERS VS RUGS ===")

def check_first_buy_tags(mints, label):
    print(f"\n{label}:")
    for pref in mints:
        for l in lines:
            if pref in l and '"e":"buy"' in l:
                m = re.search(r"Raw:\s+({.*})", l)
                if m:
                    d = json.loads(m.group(1))
                    ts = d.get("ts", [])
                    tts = d.get("tts", [])
                    sym = d.get("bs") or d.get("bn") or pref
                    print(f"  {sym:<15} [{pref}] | ts: {ts} | tts: {tts}")
                    break

check_first_buy_tags(winners, "🟢 KELOMPOK WINNERS")
check_first_buy_tags(rugs, "🔴 KELOMPOK RUGPULLS")
