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

def inspect_mint_onchain(mint, label):
    print(f"\n=======================================================")
    print(f"🔍 ON-CHAIN RPC INVESTIGASI: {label} [{mint[:8]}...]")
    print(f"=======================================================")
    res = rpc('getSignaturesForAddress', [mint, {'limit': 50}])
    sigs = res.get('result', [])
    print(f"Total signatures on-chain: {len(sigs)}")
    if not sigs: return
    sigs.reverse()
    t0 = sigs[0].get('blockTime', 0)
    print(f"Genesis: {datetime.fromtimestamp(t0, wib).strftime('%H:%M:%S')} WIB")
    
    for i, s in enumerate(sigs):
        dt = (s.get('blockTime', 0) - t0)
        t_str = datetime.fromtimestamp(s.get('blockTime', 0), wib).strftime('%H:%M:%S')
        sig_str = s.get('signature', '')[:12]
        err = s.get('err')
        print(f"  #{i+1:2d} | +{dt:3d}s ({t_str}) | sig: {sig_str}.. | err: {bool(err)}")

inspect_mint_onchain('CqqW58Cg9YmCAVvPWXHqngqqy9Wx9Zniev6djewFT21U', 'RING GENERASI 1')
inspect_mint_onchain('5VPxBPm6psMeWEXZgAve4o87VdJ9f7ovJuUMsWebjikq', 'RING GENERASI 2')
