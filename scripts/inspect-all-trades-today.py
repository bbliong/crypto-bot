import json

with open("data/dryrun-3scenarios-live.json") as f:
    d = json.load(f)

print("=== SEMUA TRADES DARI JAM 04:00 PAGI INI ===")
for k in ["ap_trifecta_allgen_30", "ap_trifecta_lategen_30", "ap_pattern15s_30", "ap_golden_rules_30", "ap_lategen_30", "ap_lategen_moon_100"]:
    sc = d.get(k, {})
    trades = sc.get("closedTrades", [])
    today_trades = [t for t in trades if t.get("closedAt", 0) >= 1732050000000 or t.get("symbol") == "FIONA"]
    print(f"\n👉 [{k}] Total Trades FIONA: {len(today_trades)}")
    for t in today_trades:
        print(f"   • Mint: {t.get('mint')[:8]}... | In: ${t.get('avgEntryPriceUsd'):.8f} -> Out: ${t.get('exitPriceUsd'):.8f} | PnL: ${t.get('realizedPnlUsd'):+.2f} ({t.get('roiPct'):+.1f}%) | Exit: {t.get('exitReason')}")
