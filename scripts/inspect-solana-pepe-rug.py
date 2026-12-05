import urllib.request
import json
from datetime import datetime, timezone, timedelta

wib = timezone(timedelta(hours=7))

rpc_url = 'https://api.mainnet-beta.solana.com'

def rpc(method, params):
    payload = {'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params}
    req = urllib.request.Request(rpc_url, data=json.dumps(payload).encode(), headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req) as resp:
        return json.loads(resp.read().decode())

# Check recent signatures of pair
sigs = rpc('getSignaturesForAddress', ['8uMCVT8ReFCCnZru7ar9S8QvKKsEXaSk4jJCZ1VFTtG5', {'limit': 50}])['result']

print(f"Latest 10 signatures on pair 8uMCVT8ReFCCnZru7ar9S8QvKKsEXaSk4jJCZ1VFTtG5:")
for s in sigs[:10]:
    bt = s.get('blockTime')
    dt_str = datetime.fromtimestamp(bt, wib).strftime('%Y-%m-%d %H:%M:%S') if bt else 'none'
    print(f"  {dt_str} WIB | sig: {s.get('signature')}")

# Let's inspect the very last signature: 5F6JFYzYFVDNkBsVnTiDHYSaeD15Ak7BMwhrBZcCLYFy6VknSEK7txQrN5eaX7dEdMydyG4KHWeQt5RdHFcTjMCc
last_tx = rpc('getTransaction', [sigs[0]['signature'], {'maxSupportedTransactionVersion': 0, 'encoding': 'jsonParsed'}])['result']
print("\nLast TX Details:")
print("BlockTime:", datetime.fromtimestamp(last_tx.get('blockTime', 0), wib).strftime('%H:%M:%S WIB'))
print("Log messages:")
for l in last_tx.get('meta', {}).get('logMessages', []):
    print(" ", l)

