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

whale1 = '4xVjmUQYTYEcMgyvJSFaz1BSmD8mcLiL6RfTqKPV1QUE'
res = rpc('getSignaturesForAddress', [whale1, {'limit': 20}])
sigs = res.get('result', [])
print(f"Total signatures for Whale 1: {len(sigs)}")

for s in sigs:
    sig = s.get('signature')
    bt = s.get('blockTime')
    t_str = datetime.fromtimestamp(bt, wib).strftime('%H:%M:%S')
    tx = rpc('getTransaction', [sig, {'maxSupportedTransactionVersion': 0}])
    res_tx = tx.get('result')
    if not res_tx: continue
    meta = res_tx.get('meta', {})
    pre_bal = meta.get('preBalances', [])
    post_bal = meta.get('postBalances', [])
    sol_diff = (post_bal[0] - pre_bal[0]) / 1e9 if len(pre_bal) > 0 and len(post_bal) > 0 else 0
    print(f"Time: {t_str} WIB | Sig: {sig[:16]}.. | SOL diff: {sol_diff:+.3f} SOL")
