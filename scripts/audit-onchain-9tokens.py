import urllib.request, json
from datetime import datetime

rpc_url = 'https://api.mainnet-beta.solana.com'

mints = [
    {"sym": "GTAVI (02:21)", "mint": "CZSpB57ucvkU61JPsx4WiJ1PXhvcsEGkPkVC5SexAPA8"},
    {"sym": "GTAVI (02:31)", "mint": "9ZUqDXh6GCfWgWGawE9w72kUns3Y1k9XdYf3XEDjPQME"},
    {"sym": "DacityCoin (02:51)", "mint": "ADURRwWVeibAcj8YcaFy6gxatFFx2UJpccaEnQ6YJk43"},
    {"sym": "PS5 (04:05)", "mint": "GNbCGxMvJYFRkJSVgRgGeF9Xzo8GEEovdXbsiXWVKemY"},
    {"sym": "NVIDIANS (07:41)", "mint": "83x5XgbEZaPPe8KQ13TV2ca2PW4Hyi1GwzX4bi4ygz57"},
    {"sym": "NVIDIANS (08:08)", "mint": "GtVUBcQAxrB39vim7rp1TMtdDKxbeQ9eSufuCtNf4Vx3"},
    {"sym": "GTAVI (10:14)", "mint": "e2hcCiFi6tHcE3AnvxwRqW753JcEoqPkgztKZsFvCee"},
    {"sym": "IDRENT (17:47)", "mint": "9QotfRX8ttmgbMggF4kCynSH4LSP4tx7APRYqqTrN7RR"},
    {"sym": "IDRENT (17:52)", "mint": "DdCLKX4mDz1gbuaxWtKxNrGKtEJEeGHxxiyjM93D3UWG"}
]

def rpc_call(method, params):
    body = json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params}).encode()
    req = urllib.request.Request(rpc_url, data=body, headers={'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0'})
    with urllib.request.urlopen(req, timeout=10) as res:
        return json.loads(res.read().decode()).get('result')

print("="*120)
print("AUDIT ON-CHAIN LANGSUNG DARI SOLANA RPC: 9 TOKEN 'FLAT' (18 NOV 2026)")
print("="*120)

for item in mints:
    m = item["mint"]
    sym = item["sym"]
    sigs = rpc_call('getSignaturesForAddress', [m, {'limit': 100}])
    if not sigs:
        print(f"❌ {sym} ({m[:8]}...): Tidak ada signature on-chain")
        continue

    # Signatures are ordered newest to oldest
    t_newest = sigs[0].get('blockTime')
    t_oldest = sigs[-1].get('blockTime')
    
    first_time_str = datetime.fromtimestamp(t_oldest).strftime('%Y-%m-%d %H:%M:%S')
    last_time_str = datetime.fromtimestamp(t_newest).strftime('%Y-%m-%d %H:%M:%S')
    duration_min = (t_newest - t_oldest) / 60.0

    print(f"\n🪙 {sym} — Mint: {m}")
    print(f"   Total On-Chain Tx (Sample max 100): {len(sigs)} transaksi")
    print(f"   Transaksi Pertama (Deploy/Buy)    : {first_time_str}")
    print(f"   Transaksi Terakhir               : {last_time_str} (Aktif selama {duration_min:.1f} menit)")

print("\n" + "="*120)
