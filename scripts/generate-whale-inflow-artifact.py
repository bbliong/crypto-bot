import json
import csv

# 1. Load Holders timeseries
print("Loading research-bundler-timeseries.jsonl...")
holders_map = {}
with open("data/research-bundler-timeseries.jsonl") as f:
    for line in f:
        try:
            d = json.loads(line)
            m = d.get("mint")
            if not m: continue
            if m not in holders_map:
                holders_map[m] = {"h_15s": None, "h_30s": None, "max": 0}
            h = d.get("holders", 0)
            if h > holders_map[m]["max"]: holders_map[m]["max"] = h
            age = d.get("ageSeconds", 0)
            if 10 <= age <= 20 and holders_map[m]["h_15s"] is None: holders_map[m]["h_15s"] = h
            if 25 <= age <= 35 and holders_map[m]["h_30s"] is None: holders_map[m]["h_30s"] = h
        except: pass

# 2. Load 506 pools
with open("data/full_whale_activity_backtest_500pools.csv") as f:
    pools = list(csv.DictReader(f))

artifact_path = "/home/bbliong/.gemini/antigravity-cli/brain/099caba4-edb8-40f1-9327-59eed1b58aa6/backtest_all_pools_whale_vs_inflow.md"

rows = []
for idx, p in enumerate(pools, 1):
    m = p["mint"]
    h = holders_map.get(m)
    if not h:
        for k in holders_map:
            if k.startswith(m): h = holders_map[k]; break
            
    s15 = float(p.get("usd_s15", 0) or 0)
    b15 = float(p.get("usd_b15", 0) or 0)
    if s15 == 0: w_status = "HOLD 100%"
    elif s15 <= 150: w_status = "SKIM"
    else: w_status = "DUMP"
    
    h15_str = str(h["h_15s"]) if (h and h["h_15s"] is not None) else "-"
    h30_str = str(h["h_30s"]) if (h and h["h_30s"] is not None) else "-"
    if h and h["h_15s"] is not None and h["h_30s"] is not None:
        inf_val = h["h_30s"] - h["h_15s"]
        inf_str = f"+{inf_val}" if inf_val >= 0 else str(inf_val)
    else:
        inf_str = "-"
    max_h_str = str(h["max"]) if (h and h["max"]) else "-"
    gain_ath = float(p.get("gain_ath_pw", 0) or 0)
    
    rows.append({
        "idx": idx,
        "sym": p["symbol"],
        "gen": p["generation"],
        "date": p["date_wib"],
        "mint": m[:8] + "...",
        "b15": f"${b15:.0f}",
        "s15": f"${s15:.0f}",
        "status": w_status,
        "h15": h15_str,
        "h30": h30_str,
        "inflow": inf_str,
        "max_h": max_h_str,
        "gain": f"+{gain_ath:.0f}%",
        "outcome": p["outcome"]
    })

print(f"Processed {len(rows)} rows.")

with open(artifact_path, "w") as f:
    f.write("# Full Backtest: Whale Hold vs Unique Buyer Inflow (All 506 Pools)\n\n")
    f.write("Dokumen ini berisi rekaman data asli tanpa sampling dari seluruh 506 pool historis whale.\n\n")
    f.write("### Definisi Kolom:\n")
    f.write("- **Whale Buy / Sell (15s)**: Akumulasi order Buy / Sell Whale dalam USD pada detik 0–15s.\n")
    f.write("- **Status Whale**: `HOLD 100%` (Sell = $0), `SKIM` (Sell <= $150), `DUMP` (Sell > $150).\n")
    f.write("- **H15**: Jumlah Unique Holders (Buyer) pada detik ke-15.\n")
    f.write("- **H30**: Jumlah Unique Holders (Buyer) pada detik ke-30.\n")
    f.write("- **Inflow (15s->30s)**: Pertumbuhan Unique Buyer baru dari detik 15 ke detik 30.\n")
    f.write("- **Max H**: Puncak Unique Holders (ATH) sepanjang siklus koin.\n")
    f.write("- **ATH Gain**: Puncak kenaikan harga pasca-masuk whale.\n")
    f.write("- **Outcome**: Hasil trading bot (WIN +30% TP, LOSS -15% SL, FLAT/SCRATCH).\n\n")
    f.write("| # | Token | Gen | Tanggal (WIB) | Mint | Whale Buy | Whale Sell | Status Whale | H15 | H30 | Inflow (15s->30s) | Max H | ATH Gain | Outcome |\n")
    f.write("| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |\n")
    for r in rows:
        f.write(f"| {r['idx']} | {r['sym']} | {r['gen']} | {r['date']} | `{r['mint']}` | {r['b15']} | {r['s15']} | {r['status']} | {r['h15']} | {r['h30']} | {r['inflow']} | {r['max_h']} | {r['gain']} | {r['outcome']} |\n")

print(f"Artifact {artifact_path} successfully generated with {len(rows)} rows.")
