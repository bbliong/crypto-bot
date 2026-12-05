import json
from datetime import datetime, timezone, timedelta

wib = timezone(timedelta(hours=7))

with open("data/dryrun-3scenarios-live.json") as f:
    d = json.load(f)

mints_order = [
    ("CLYwGKaU", "Gen 1", "04:22 WIB"),
    ("6UE4K8fV", "Gen 2", "04:25 WIB"),
    ("2Bir4pJa", "Gen 3", "04:31 WIB"),
    ("BaRxoMYY", "Gen 4", "04:40 WIB"),
    ("CNtsRNfx", "Gen 5", "04:49 WIB"),
    ("BE42Uton", "Gen 6", "04:55 WIB"),
    ("EmUh5ojQ", "Gen 7", "05:24 WIB"),
    ("HPaegQHS", "Gen 8", "05:25 WIB"),
]

mint_to_gen = {m[0]: (m[1], m[2]) for m in mints_order}

scenarios_order = [
    "ap_trifecta_allgen_30",
    "ap_trifecta_lategen_30",
    "ap_pattern15s_30",
    "ap_golden_rules_30",
    "ap_lategen_30",
    "ap_lategen_moon_100"
]

all_trades = []

for sc_k in scenarios_order:
    sc = d.get(sc_k, {})
    name = sc.get("name", sc_k)
    closed = sc.get("closedTrades", [])
    events = sc.get("recentEvents", [])
    
    for t in closed:
        if t.get("symbol") == "FIONA":
            m_prefix = t.get("mint", "")[:8]
            gen_info = mint_to_gen.get(m_prefix, ("Unknown Gen", ""))
            
            # Find entry event for price
            entry_p = 0.0
            exit_p = 0.0
            for ev in events:
                if ev.get("mint") == t.get("mint") and ev.get("action") == "BUY":
                    entry_p = ev.get("priceUsd", 0.0)
                if ev.get("mint") == t.get("mint") and ev.get("action") == "SELL":
                    exit_p = ev.get("priceUsd", 0.0)
                    
            all_trades.append({
                "scenario_key": sc_k,
                "scenario_name": name,
                "gen": gen_info[0],
                "time_deploy": gen_info[1],
                "mint": m_prefix,
                "invested": t.get("totalInvestedUsd", 5.0),
                "returned": t.get("totalReturnedUsd", 0),
                "pnl": t.get("realizedPnlUsd", 0),
                "roi": t.get("roiPct", 0),
                "entry_p": entry_p,
                "exit_p": exit_p,
                "opened_at": datetime.fromtimestamp(t.get("openedAt", 0)/1000, wib).strftime("%H:%M:%S") if t.get("openedAt") else "-",
                "closed_at": datetime.fromtimestamp(t.get("closedAt", 0)/1000, wib).strftime("%H:%M:%S") if t.get("closedAt") else "-",
                "reason": t.get("exitReason", "")
            })

by_gen = {}
for t in all_trades:
    g = t["gen"]
    if g not in by_gen: by_gen[g] = []
    by_gen[g].append(t)

for gen_label, time_d in [(m[1], m[2]) for m in mints_order]:
    trades = by_gen.get(gen_label, [])
    print(f"\n==========================================================================================")
    print(f"📍 {gen_label.upper()} ({time_d}) - {len(trades)} Skenario Eksekusi Masuk")
    print(f"==========================================================================================")
    if not trades:
        print("  ❌ TIDAK ADA YANG MASUK — Ditolak oleh Filter Safeguards (Inflow/FOMO Cap)")
    else:
        for tr in trades:
            win_tag = "🟢 WIN" if tr['pnl'] > 0 else "🔴 LOSS"
            print(f"  • [{win_tag}] {tr['scenario_name']}")
            print(f"    Waktu  : Beli {tr['opened_at']} WIB -> Jual {tr['closed_at']} WIB")
            print(f"    Harga  : Masuk ${tr['entry_p']:.8f} -> Keluar ${tr['exit_p']:.8f}")
            print(f"    Hasil  : PnL ${tr['pnl']:+.2f} ({tr['roi']:+.1f}%) | Modal $5.00 -> Terima ${tr['returned']:.2f}")
            print(f"    Alasan : {tr['reason']}")
