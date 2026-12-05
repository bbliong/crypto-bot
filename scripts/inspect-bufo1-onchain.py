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

mint = '6PLTC4RBo9pywmdVgy751WDG9d1UXTZjjWa7TYqeJuzD'
res = rpc('getSignaturesForAddress', [mint, {'limit': 50}])
sigs = res.get('result', [])
print(f"Total signatures on-chain for Bufo 1: {len(sigs)}")

sigs.reverse()
if sigs:
    t0 = sigs[0].get('blockTime', 0)
    print(f"Genesis BlockTime: {datetime.fromtimestamp(t0, wib).strftime('%H:%M:%S')} WIB")
    for i, s in enumerate(sigs):
        bt = s.get('blockTime', 0)
        dt = bt - t0
        t_str = datetime.fromtimestamp(bt, wib).strftime('%H:%M:%S')
        sig_str = s.get('signature', '')[:16]
        err = s.get('err')
        print(f"  #{i+1:2d} | +{dt:3d}s ({t_str}) | sig: {sig_str}.. | err: {bool(err)}")
