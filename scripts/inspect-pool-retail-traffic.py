import json, time
from solana.rpc.api import Client
from solders.pubkey import Pubkey

# Gunakan RPC lokal / mainnet
client = Client("https://api.mainnet-beta.solana.com")

pools = [
    {"label": "Trademark Gen 1 (Rugpull 34s)", "pool": "mkY4ZSuHCYZ3f6xfphHBqXTfm6bsLAC44NNZYpNzuzB"},
    {"label": "Trademark Gen 2 (Rugpull 24s)", "pool": "8GJUAcibXXR6Ho9zm4ukwKngUJqQufaofJtM18cjFhQq"},
    {"label": "Trademark Gen 3 (Rugpull 96s)", "pool": "7FyYzXMTtgj8AgWh3E7yKU7Pia7AHZ4yA9snY9Jbphq"},
    {"label": "Trademark Gen 4 (Winner 20m)", "pool": "8gtR4QJJuKv8nFNJceHt8rpmRTwD87NqfuEUUZY586MM"},
    {"label": "S&P500 Gen 1 (Rugpull 65s)", "pool": "6NvFkHyoKWoHxquPmsD8tK2U2vYfK5p1K8pQ2n4r9vJ"},
    {"label": "CULPER (Rugpull 113s)", "pool": "4XH3NYnaSMY2M6zx6w2jM1q8oZ7s9Q4kL7s9Q4kL7s9"}
]

TARGET_WHALE = "3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34"
DEV_TRADEMARK = "DbVza4wbvFZ1WGm44yMLtQnL8ry9cQfSUZaL9BnRuzLX"

results = []

for p_info in pools:
    label = p_info["label"]
    p_addr = p_info["pool"]
    print(f"\nScanning Pool: {label} ({p_addr})...")
    try:
        pk = Pubkey.from_string(p_addr)
        resp = client.get_signatures_for_address(pk, limit=100)
        sigs = resp.value
        total_pool_tx = len(sigs)
        print(f"  Total Transaksi di Pool Ini: {total_pool_tx} tx")
        
        # Ambil sampel transaksi untuk cek signer
        whale_tx_count = 0
        dev_tx_count = 0
        retail_tx_count = 0
        retail_signers = set()
        
        # Cek parsed tx untuk beberapa sampel
        for s in sigs[:25]:
            time.sleep(0.1) # Hindari 429
            try:
                tx_resp = client.get_parsed_transaction(s.signature, max_supported_transaction_version=0)
                tx_data = tx_resp.value
                if not tx_data: continue
                signers = [acc.pubkey for acc in tx_data.transaction.transaction.message.account_keys if acc.signer]
                s_str = [str(x) for x in signers]
                
                is_whale = TARGET_WHALE in s_str
                is_dev = DEV_TRADEMARK in s_str
                
                if is_whale:
                    whale_tx_count += 1
                elif is_dev:
                    dev_tx_count += 1
                else:
                    retail_tx_count += 1
                    for sig_pub in s_str:
                        retail_signers.add(sig_pub)
            except Exception as e:
                pass
                
        results.append({
            "label": label,
            "total_tx": total_pool_tx,
            "sample_analyzed": min(25, total_pool_tx),
            "whale_tx": whale_tx_count,
            "dev_tx": dev_tx_count,
            "retail_tx": retail_tx_count,
            "unique_retail_wallets": len(retail_signers)
        })
    except Exception as e:
        print(f"  Error scanning pool: {e}")

print("\n" + "="*80)
print(f"{'POOL':<32} | {'TOTAL TX':<10} | {'WHALE TX':<10} | {'DEV TX':<8} | {'RETAIL TX':<10} | {'RETAIL WALLETS'}")
print("="*80)
for r in results:
    print(f"{r['label']:<32} | {r['total_tx']:<10} | {r['whale_tx']:<10} | {r['dev_tx']:<8} | {r['retail_tx']:<10} | {r['unique_retail_wallets']} wallet luar")
