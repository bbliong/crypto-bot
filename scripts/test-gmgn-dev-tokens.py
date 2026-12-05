import urllib.request
import json

with open("data/gmgn-auth.json") as f:
    auth = json.load(f)["authorization"]

dev_wallets = [
    ("DbVza4wbvFZ1WGm44yMLtQnL8ry9cQfSUZaL9BnRuzLX", "Dev Pepetide / Trademark / BTC"),
    ("7NugrjJsQB8tAdRbfgJAtowuN3dNT4KGzpe1ZbNvvhom", "Dev RING / MEOW"),
    ("2y1eanue2neLHPLhsFgyarkAKL9WsW2zyqEgVf55kYXL", "Dev RING Gen 1"),
]

headers = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    "Authorization": auth,
    "Accept": "application/json"
}

for dev, label in dev_wallets:
    url = f"https://gmgn.ai/api/v1/dev_created_tokens/sol/{dev}"
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req) as resp:
            data = json.loads(resp.read().decode())
            print(f"\n=======================================================")
            print(f"Dev: {label} ({dev[:8]}...)")
            tokens = data.get("data", {}).get("tokens", [])
            print(f"Total Tokens Returned: {len(tokens)}")
            if tokens:
                print("Sample Token Keys:", list(tokens[0].keys()))
                for t in tokens[:5]:
                    sym = t.get("symbol")
                    mint = t.get("token_address")[:8]
                    # check fields related to bundler, rat, holder, etc.
                    bundler_fields = {k: v for k, v in t.items() if any(x in k.lower() for x in ["bundle", "rat", "snip", "rug", "hold", "pump"])}
                    print(f"  {sym:<10} [{mint}..] | {bundler_fields}")
    except Exception as e:
        print(f"Error {label}: {e}")
