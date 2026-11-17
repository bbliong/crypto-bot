#!/usr/bin/env python3
import json
import subprocess
import os

def main():
    print("Mengekstrak 55,899 WS events untuk Rule Mining...")
    cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-08 00:00:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
    res = subprocess.run(cmd, stdout=subprocess.PIPE, text=True)

    events = []
    for line in res.stdout.split("\n"):
        if "Raw: " in line:
            try:
                events.append(json.loads(line[line.index("Raw: ") + 5:].strip()))
            except: pass

    tokens = {}
    for e in events:
        m = e.get("a")
        if m: tokens.setdefault(m, []).append(e)

    target_whale = "3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34"

    pools = []
    for mint, evs in tokens.items():
        evs.sort(key=lambda x: x.get("t", 0))
        first_buy = next((e for e in evs if e.get("e") == "buy" and (float(e.get("qa") or 0) >= 20 or float(e.get("au") or 0) >= 1800)), None)
        if first_buy:
            t0 = first_buy.get("t", 0)
            p0 = float(first_buy.get("pu") or 0)
            if p0 > 0 and t0 > 0:
                pools.append({
                    "mint": mint,
                    "symbol": first_buy.get("bs") or first_buy.get("bn") or mint[:8],
                    "t0": t0,
                    "p0": p0,
                    "first_buy": first_buy,
                    "events": evs,
                    "duration": evs[-1].get("t", 0) - t0,
                    "dev_wallet": first_buy.get("ad")
                })

    pools.sort(key=lambda x: x["t0"])

    sym_counts = {}
    for p in pools:
        s = p["symbol"]
        sym_counts[s] = sym_counts.get(s, 0) + 1
        p["generation"] = sym_counts[s]

    print(f"Total Pools Valid: {len(pools)}")

    # Ekstrak fitur untuk setiap pool
    dataset = []

    for p in pools:
        t0 = p["t0"]
        p0 = p["p0"]
        evs = p["events"]
        dev = p["dev_wallet"]

        # Label: Apakah koin ini RUNNER (mencapai gain >= +30% dari p0 dalam 180s)
        # Atau LOSER/RUG (drop <= -15% atau mati)
        evs_180s = [e for e in evs if 0 <= (e.get("t", 0) - t0) <= 180 and float(e.get("pu") or 0) > 0]
        max_gain_180s = 0.0
        min_gain_180s = 0.0
        is_runner_30 = False
        is_rug_or_dump = False

        consecutive_sl = 0
        for e in evs_180s:
            pu = float(e.get("pu") or 0)
            g = ((pu - p0) / p0) * 100
            if g > max_gain_180s: max_gain_180s = g
            if g < min_gain_180s: min_gain_180s = g
            
            if g >= 30.0 and not is_rug_or_dump:
                is_runner_30 = True
                break
            if g <= -15.0:
                consecutive_sl += 1
                if consecutive_sl >= 3:
                    is_rug_or_dump = True
                    break
            else:
                consecutive_sl = 0

        # Fitur yang bisa diobservasi di 10-15 detik pertama:
        evs_15s = [e for e in evs if 0 <= (e.get("t", 0) - t0) <= 15]
        evs_10s = [e for e in evs if 0 <= (e.get("t", 0) - t0) <= 10]

        # 1. Whale stats
        whale_sol = float(p["first_buy"].get("qa") or 0)
        whale_usd = float(p["first_buy"].get("au") or 0)

        # 2. Apakah whale menjual dalam 15s pertama?
        whale_sells_15s = [e for e in evs_15s if e.get("m") == target_whale and e.get("e") == "sell"]
        whale_sold_in_15s = len(whale_sells_15s) > 0

        # 3. Jumlah buy & sell dari pihak lain dalam 15s
        other_buys_15s = [e for e in evs_15s if e.get("m") != target_whale and e.get("e") == "buy"]
        other_sells_15s = [e for e in evs_15s if e.get("m") != target_whale and e.get("e") == "sell"]
        
        buy_count_15s = len(other_buys_15s)
        sell_count_15s = len(other_sells_15s)
        
        other_buy_sol_15s = sum(float(e.get("qa") or 0) for e in other_buys_15s)
        other_sell_sol_15s = sum(float(e.get("qa") or 0) for e in other_sells_15s)

        # 4. Pembeli unik dalam 15s
        unique_buyers_15s = len(set(e.get("m") for e in other_buys_15s if e.get("m")))

        # 5. Dev sell dalam 15s
        dev_sold_15s = any(e.get("m") == dev and e.get("e") == "sell" for e in evs_15s) if dev else False

        # 6. Largest sell dalam 15s (USD)
        sells_15s_usd = [float(e.get("au") or 0) for e in other_sells_15s]
        largest_sell_15s_usd = max(sells_15s_usd) if sells_15s_usd else 0.0

        # 7. Harga di detik 10 & 15 vs p0
        p_10s_evs = [e for e in evs_10s if float(e.get("pu") or 0) > 0]
        p_15s_evs = [e for e in evs_15s if float(e.get("pu") or 0) > 0]
        
        p_10s = float(p_10s_evs[-1].get("pu")) if p_10s_evs else p0
        p_15s = float(p_15s_evs[-1].get("pu")) if p_15s_evs else p0
        
        gain_10s = ((p_10s - p0) / p0) * 100
        gain_15s = ((p_15s - p0) / p0) * 100

        # 8. Apakah ada transaksi baru tiba di <= 15s?
        has_new_trade_15s = len(evs_15s) > 1

        dataset.append({
            "mint": p["mint"],
            "symbol": p["symbol"],
            "generation": p["generation"],
            "is_runner_30": is_runner_30,
            "is_rug_or_dump": is_rug_or_dump,
            "max_gain_180s": max_gain_180s,
            "whale_sol": whale_sol,
            "whale_sold_in_15s": whale_sold_in_15s,
            "buy_count_15s": buy_count_15s,
            "sell_count_15s": sell_count_15s,
            "other_buy_sol_15s": other_buy_sol_15s,
            "other_sell_sol_15s": other_sell_sol_15s,
            "unique_buyers_15s": unique_buyers_15s,
            "dev_sold_15s": dev_sold_15s,
            "largest_sell_15s_usd": largest_sell_15s_usd,
            "gain_10s": gain_10s,
            "gain_15s": gain_15s,
            "has_new_trade_15s": has_new_trade_15s,
            "duration": p["duration"]
        })

    total = len(dataset)
    runners = [d for d in dataset if d["is_runner_30"]]
    rugs = [d for d in dataset if d["is_rug_or_dump"]]
    stagnant = [d for d in dataset if not d["is_runner_30"] and not d["is_rug_or_dump"]]

    print(f"\nDistribusi Hasil Token (Baseline 180s):")
    print(f"  - RUNNER (Capai TP +30%) : {len(runners)} token ({len(runners)/total*100:.1f}%)")
    print(f"  - RUG / DUMP (Drop <= -15%): {len(rugs)} token ({len(rugs)/total*100:.1f}%)")
    print(f"  - STAGNAN / FLAT         : {len(stagnant)} token ({len(stagnant)/total*100:.1f}%)")

    # MENGUJI BERBAGAI KANDIDAT RULES:
    rules = [
        {
            "name": "RULE 1: Generation >= 4 (Sweet Spot Gen 4+)",
            "fn": lambda d: d["generation"] >= 4
        },
        {
            "name": "RULE 2: New Trade Confirmed in <= 15s (Ada Pembeli Lanjutan)",
            "fn": lambda d: d["has_new_trade_15s"]
        },
        {
            "name": "RULE 3: Unique Buyers >= 2 in first 15s",
            "fn": lambda d: d["unique_buyers_15s"] >= 2
        },
        {
            "name": "RULE 4: Unique Buyers >= 3 in first 15s",
            "fn": lambda d: d["unique_buyers_15s"] >= 3
        },
        {
            "name": "RULE 5: Price Gain at 15s >= +5% (Momentum Positif)",
            "fn": lambda d: d["gain_15s"] >= 5.0
        },
        {
            "name": "RULE 6: Price Gain at 15s >= +10% (Strong Momentum)",
            "fn": lambda d: d["gain_15s"] >= 10.0
        },
        {
            "name": "RULE 7: No Whale Sell in 15s & No Dev Sell in 15s",
            "fn": lambda d: not d["whale_sold_in_15s"] and not d["dev_sold_15s"]
        },
        {
            "name": "RULE 8: Largest Sell in 15s < $300 (Anti-Dump)",
            "fn": lambda d: d["largest_sell_15s_usd"] < 300
        },
        # KOMBINASI POWER RULES:
        {
            "name": "⭐ COMBO A: Gen >= 3 + Gain 15s >= +5% + Unique Buyers >= 2",
            "fn": lambda d: d["generation"] >= 3 and d["gain_15s"] >= 5.0 and d["unique_buyers_15s"] >= 2
        },
        {
            "name": "🏆 COMBO B: Gen >= 4 + Gain 15s >= +5% + Largest Sell < $300",
            "fn": lambda d: d["generation"] >= 4 and d["gain_15s"] >= 5.0 and d["largest_sell_15s_usd"] < 300
        },
        {
            "name": "👑 COMBO C (Golden Filter): (Gen >= 2) + (Unique Buyers >= 3) + (Gain 15s >= +10%) + (Whale Not Sold)",
            "fn": lambda d: d["generation"] >= 2 and d["unique_buyers_15s"] >= 3 and d["gain_15s"] >= 10.0 and not d["whale_sold_in_15s"]
        },
        {
            "name": "🛑 KILL SWITCH: Dump Filter (Whale Sold in 15s OR Largest Sell > $500 OR Gain 15s < -5%)",
            "fn": lambda d: d["whale_sold_in_15s"] or d["largest_sell_15s_usd"] > 500 or d["gain_15s"] < -5.0,
            "is_kill_switch": True
        }
    ]

    print("\n" + "="*95)
    print("🔬 EVALUASI RULES: MEMILIH TOKEN NAIK (RUNNER) vs MENGHINDARI TOKEN RUG/DROP")
    print("="*95)
    print(f"{'Rule Name':<45} | {'Passed':<7} | {'Runners':<8} | {'Rugs':<6} | {'Win Rate':<10} | {'Rug Filtered':<12}")
    print("-" * 95)

    for r in rules:
        is_ks = r.get("is_kill_switch", False)
        if not is_ks:
            passed = [d for d in dataset if r["fn"](d)]
            p_runners = sum(1 for d in passed if d["is_runner_30"])
            p_rugs = sum(1 for d in passed if d["is_rug_or_dump"])
            wr = (p_runners / len(passed) * 100) if passed else 0
            rug_filtered_pct = ((len(rugs) - p_rugs) / len(rugs) * 100) if rugs else 0
            print(f"{r['name']:<45} | {len(passed):<7} | {p_runners:<8} | {p_rugs:<6} | {wr:>6.1f}%   | {rug_filtered_pct:>5.1f}% dihindari")
        else:
            # Kill switch test: berapa banyak rug yang berhasil ditangkap oleh kill switch
            caught = [d for d in dataset if r["fn"](d)]
            caught_rugs = sum(1 for d in caught if d["is_rug_or_dump"])
            caught_runners = sum(1 for d in caught if d["is_runner_30"])
            print("-" * 95)
            print(f"🚨 {r['name']:<43} | {len(caught):<7} | {caught_runners:<8} | {caught_rugs:<6} | (Tertangkap: {caught_rugs}/{len(rugs)} Rugs, False Stop: {caught_runners} Winners)")
    print("="*95)

    with open("data/winning_rules_mining.json", "w") as f:
        json.dump(dataset, f, indent=2)

if __name__ == "__main__":
    main()
