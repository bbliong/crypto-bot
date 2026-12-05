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

res = rpc('getSignaturesForAddress', ['8uMCVT8ReFCCnZru7ar9S8QvKKsEXaSk4jJCZ1VFTtG5', {'limit': 20}])
sigs = res.get('result', [])

for s in sigs[1:8]:
    sig = s['signature']
    bt = s.get('blockTime', 0)
    dt_str = datetime.fromtimestamp(bt, wib).strftime('%H:%M:%S')
    tx_res = rpc('getTransaction', [sig, {'maxSupportedTransactionVersion': 0, 'encoding': 'jsonParsed'}])
    tx = tx_res.get('result') or {}
    logs = tx.get('meta', {}).get('logMessages', [])
    instructions = [l for l in logs if 'Instruction:' in l]
    account_keys = tx.get('transaction', {}).get('message', {}).get('accountKeys', [])
    signer_key = 'unknown'
    if account_keys:
        first_key = account_keys[0]
        signer_key = first_key.get('pubkey') if isinstance(first_key, dict) else str(first_key)
    print(f"[{dt_str}] Signer: {signer_key[:8]}... | Instructions: {instructions}")
