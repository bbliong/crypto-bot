import urllib.request
import json
import time
from datetime import datetime, timezone, timedelta

wib = timezone(timedelta(hours=7))

wallet = "3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34"
rpc_url = "https://api.mainnet-beta.solana.com" # or check solana-rpc-config

try:
    with open("scripts/solana-rpc-config.mjs") as f:
        c = f.read()
        import re
        m = re.search(r'https://[^\s\'"]+', c)
        if m: rpc_url = m.group(0)
except:
    pass

print(f"Menggunakan RPC: {rpc_url[:35]}...")

req = urllib.request.Request(
    rpc_url,
    data=json.dumps({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "getSignaturesForAddress",
        "params": [wallet, {"limit": 100}]
    }).encode("utf-8"),
    headers={"Content-Type": "application/json"}
)

try:
    with urllib.request.urlopen(req, timeout=10) as resp:
        data = json.loads(resp.read().decode())
        sigs = data.get("result", [])
        print(f"Total signatures retrieved: {len(sigs)}")
        
        # Breakdown by hour
        hourly_counts = {}
        for s in sigs:
            bt = s.get("blockTime")
            if not bt: continue
            dt = datetime.fromtimestamp(bt, wib)
            hour_str = dt.strftime("%Y-%m-%d %H:00")
            hourly_counts[hour_str] = hourly_counts.get(hour_str, 0) + 1
            
        print("\nAktivitas Transaksi On-Chain Wallet per Jam:")
        for h, cnt in sorted(hourly_counts.items(), reverse=True):
            print(f"  {h} WIB : {cnt} transaksi")
            
        if sigs:
            first_bt = datetime.fromtimestamp(sigs[-1]["blockTime"], wib)
            last_bt = datetime.fromtimestamp(sigs[0]["blockTime"], wib)
            print(f"\nRentang: {first_bt.strftime('%H:%M:%S')} -> {last_bt.strftime('%H:%M:%S')} WIB")
            
except Exception as e:
    print(f"Error querying RPC: {e}")
