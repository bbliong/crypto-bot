import urllib.request
import json
import time
from datetime import datetime, timezone, timedelta

wib = timezone(timedelta(hours=7))
wallet = "3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34"
rpc_url = "https://api.mainnet-beta.solana.com"

try:
    with open("scripts/solana-rpc-config.mjs") as f:
        c = f.read()
        import re
        m = re.search(r'https://[^\s\'"]+', c)
        if m: rpc_url = m.group(0)
except:
    pass

all_sigs = []
before = None

print("Mengambil riwayat transaksi on-chain whale sejak kemarin...")

for page in range(10): # up to 1000 txs
    params = [wallet, {"limit": 100}]
    if before:
        params[1]["before"] = before
        
    req = urllib.request.Request(
        rpc_url,
        data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": "getSignaturesForAddress", "params": params}).encode("utf-8"),
        headers={"Content-Type": "application/json"}
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            data = json.loads(resp.read().decode())
            batch = data.get("result", [])
            if not batch: break
            all_sigs.extend(batch)
            before = batch[-1]["signature"]
            earliest_bt = batch[-1].get("blockTime")
            if earliest_bt and earliest_bt < time.time() - (12 * 3600): # 12 hours ago
                break
    except Exception as e:
        print(f"Error at page {page}: {e}")
        break

print(f"Total transaksi on-chain ditarik: {len(all_sigs)}")

hourly_counts = {}
for s in all_sigs:
    bt = s.get("blockTime")
    if not bt: continue
    dt = datetime.fromtimestamp(bt, wib)
    hour_str = dt.strftime("%Y-%m-%d %H:00")
    hourly_counts[hour_str] = hourly_counts.get(hour_str, 0) + 1

print("\n--- RINGKASAN AKTIVITAS ON-CHAIN WHALE PER JAM (WIB) ---")
for h, cnt in sorted(hourly_counts.items()):
    print(f"  {h} WIB : {cnt:4d} transaksi")
