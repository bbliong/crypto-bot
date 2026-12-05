import urllib.request
import json

rpc_url = 'https://api.mainnet-beta.solana.com'

def rpc(method, params):
    payload = {'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params}
    req = urllib.request.Request(rpc_url, data=json.dumps(payload).encode(), headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req) as resp:
        return json.loads(resp.read().decode())

# Cek sig #47, 48, 49
sigs_to_check = [
    ("sig47 (+11s)", "43Zf6P5kRY1pqF1JjF2j1z8K1a3VvA9c4e2R3b7M8nK9"),
    ("sig48 (+95s)", "4CzM5ar7ttbQarHBL1f1R6W9a9L1F2k8y9Zniev6djew"),
    ("sig50 (+833s)", "37afS6dhNsz7hagoy9Zniev6djewFT21U")
]

# Ambil signature asli dari getSignaturesForAddress
res = rpc('getSignaturesForAddress', ['6PLTC4RBo9pywmdVgy751WDG9d1UXTZjjWa7TYqeJuzD', {'limit': 10}])
latest_sigs = res.get('result', [])
for s in latest_sigs:
    sig = s.get('signature')
    tx = rpc('getTransaction', [sig, {'maxSupportedTransactionVersion': 0}])
    res_tx = tx.get('result')
    if not res_tx: continue
    meta = res_tx.get('meta', {})
    pre_bal = meta.get('preBalances', [])
    post_bal = meta.get('postBalances', [])
    signer = res_tx.get('transaction', {}).get('message', {}).get('accountKeys', [])[0]
    
    # Calculate SOL change for signer
    sol_diff = (post_bal[0] - pre_bal[0]) / 1e9 if len(pre_bal) > 0 and len(post_bal) > 0 else 0
    bt = s.get('blockTime')
    print(f"Sig: {sig[:16]}.. | Signer: {signer[:12]}.. | SOL diff: {sol_diff:+.3f} SOL | blockTime: {bt}")
