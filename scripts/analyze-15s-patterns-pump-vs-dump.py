#!/usr/bin/env python3
import json
import subprocess
import numpy as np

def main():
    print("Membaca data pool & events untuk analisa pola 15 detik...")
    cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-08 00:00:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
    res = subprocess.run(cmd, stdout=subprocess.PIPE, text=True)

    events = []
    for line in res.stdout.split("\n"):
        if "Raw: " in line:
            try:
                events.append(json.loads(line[line.index("Raw: ") + 5:].strip()))
            except:
                pass

    tokens = {}
    for e in events:
        mint = e.get("a")
        if mint:
            tokens.setdefault(mint, []).append(e)

    whale_pools = []
    for mint, evs in tokens.items():
        evs.sort(key=lambda x: x.get("t", 0))
        first_buy = next((e for e in evs if e.get("e") == "buy"), None)
        if first_buy and (float(first_buy.get("qa") or 0) >= 20 or float(first_buy.get("au") or 0) >= 1800):
            sym = first_buy.get("bs") or first_buy.get("bn") or mint[:8]
            t0 = first_buy.get("t", 0)
            p0 = float(first_buy.get("pu") or 0)
            if p0 > 0 and t0 > 0:
                whale_pools.append({
                    "mint": mint,
                    "symbol": sym,
                    "t0": t0,
                    "p0": p0,
                    "first_buy": first_buy,
                    "events": evs,
                    "duration": evs[-1].get("t", 0) - t0
                })

    whale_pools.sort(key=lambda x: x["t0"])

    sym_counts = {}
    for p in whale_pools:
        s = p["symbol"]
        sym_counts[s] = sym_counts.get(s, 0) + 1
        p["generation"] = sym_counts[s]

    print(f"Total Whale Pools valid teranalisis: {len(whale_pools)}")

    # Klasifikasikan setiap pool berdasarkan hasil akhirnya di 60-180 detik:
    # 1. WINNER (Pump >= +25%)
    # 2. DUMP (Drop <= -15% atau rugpull sebelum profit)
    # 3. FLAT / DEAD (tidak ada pergerakan / stagnan)

    winners = []
    dumps = []
    flats = []

    for p in whale_pools:
        t0 = p["t0"]
        p0 = p["p0"]
        evs = p["events"]
        evs_60s = [e for e in evs if 0 <= (e.get("t", 0) - t0) <= 90 and float(e.get("pu") or 0) > 0]
        
        prices_60s = [float(e.get("pu")) for e in evs_60s]
        if not prices_60s:
            flats.append(p)
            continue
        
        max_p = max(prices_60s)
        min_p = min(prices_60s)
        max_gain = ((max_p - p0) / p0) * 100
        max_dd = ((min_p - p0) / p0) * 100

        # Cari waktu kejadian max_gain vs max_dd
        idx_max = prices_60s.index(max_p)
        idx_min = prices_60s.index(min_p)

        if max_gain >= 25.0 and (idx_max < idx_min or max_dd > -15.0):
            p["classification"] = "WINNER"
            p["max_gain"] = max_gain
            winners.append(p)
        elif max_dd <= -15.0:
            p["classification"] = "DUMP"
            p["max_gain"] = max_gain
            p["max_dd"] = max_dd
            dumps.append(p)
        else:
            p["classification"] = "FLAT"
            flats.append(p)

    print(f"\nKlasifikasi Pool:")
    print(f"  WINNER (Pump >= +25%) : {len(winners)} pool")
    print(f"  DUMP   (Drop <= -15%) : {len(dumps)} pool")
    print(f"  FLAT   (Stagnan)      : {len(flats)} pool")

    # Sekarang analisa mikro-struktur di detik 0 s/d 15:
    def extract_15s_metrics(pool_list):
        metrics = {
            "whale_sell_in_15s_pct": 0,
            "has_second_buyer_15s_pct": 0,
            "avg_first_follow_buyer_sec": [],
            "avg_trades_count_15s": [],
            "avg_buy_trades_count_15s": [],
            "avg_sell_trades_count_15s": [],
            "avg_buy_volume_usd_15s": [],
            "avg_sell_volume_usd_15s": [],
            "buy_volume_ratio_15s": [],
            "price_surge_15s_pct": [],
            "fomo_surge_above_65_pct": 0,
            "stagnant_0pct_gain_pct": 0,
            "distinct_buyers_count_15s": [],
            "generations": []
        }

        for p in pool_list:
            t0 = p["t0"]
            p0 = p["p0"]
            evs = p["events"]
            evs_15s = [e for e in evs if 0 < (e.get("t", 0) - t0) <= 15]

            # 1. Whale sell di 15 detik pertama?
            whale_addr = p["first_buy"].get("m") # target wallet address
            whale_sells = [e for e in evs_15s if e.get("e") == "sell" and e.get("m") == whale_addr]
            if whale_sells:
                metrics["whale_sell_in_15s_pct"] += 1

            # 2. Pembeli retail/follower kedua?
            buys_15s = [e for e in evs_15s if e.get("e") == "buy" and e.get("m") != whale_addr]
            sells_15s = [e for e in evs_15s if e.get("e") == "sell"]

            if buys_15s:
                metrics["has_second_buyer_15s_pct"] += 1
                first_follow_time = buys_15s[0].get("t", 0) - t0
                metrics["avg_first_follow_buyer_sec"].append(first_follow_time)
                distinct_buyers = len(set(e.get("ad") or e.get("m") for e in buys_15s))
                metrics["distinct_buyers_count_15s"].append(distinct_buyers)
            else:
                metrics["distinct_buyers_count_15s"].append(0)

            buy_vol = sum(float(e.get("au") or 0) for e in buys_15s)
            sell_vol = sum(float(e.get("au") or 0) for e in sells_15s)
            total_vol = buy_vol + sell_vol

            metrics["avg_trades_count_15s"].append(len(evs_15s))
            metrics["avg_buy_trades_count_15s"].append(len(buys_15s))
            metrics["avg_sell_trades_count_15s"].append(len(sells_15s))
            metrics["avg_buy_volume_usd_15s"].append(buy_vol)
            metrics["avg_sell_volume_usd_15s"].append(sell_vol)
            if total_vol > 0:
                metrics["buy_volume_ratio_15s"].append((buy_vol / total_vol) * 100)

            # 3. Kenaikan harga di detik 15
            p_15s = float(evs_15s[-1].get("pu")) if evs_15s and float(evs_15s[-1].get("pu") or 0) > 0 else p0
            surge_15s = ((p_15s - p0) / p0) * 100
            metrics["price_surge_15s_pct"].append(surge_15s)

            if surge_15s > 65.0:
                metrics["fomo_surge_above_65_pct"] += 1
            if abs(surge_15s) < 0.1:
                metrics["stagnant_0pct_gain_pct"] += 1

            metrics["generations"].append(p["generation"])

        n = len(pool_list) if pool_list else 1
        res = {
            "total_pools": len(pool_list),
            "whale_sell_in_15s_pct": (metrics["whale_sell_in_15s_pct"] / n) * 100,
            "has_second_buyer_15s_pct": (metrics["has_second_buyer_15s_pct"] / n) * 100,
            "avg_first_follow_buyer_sec": np.mean(metrics["avg_first_follow_buyer_sec"]) if metrics["avg_first_follow_buyer_sec"] else 0,
            "avg_trades_count_15s": np.mean(metrics["avg_trades_count_15s"]) if metrics["avg_trades_count_15s"] else 0,
            "avg_buy_trades_count_15s": np.mean(metrics["avg_buy_trades_count_15s"]) if metrics["avg_buy_trades_count_15s"] else 0,
            "avg_sell_trades_count_15s": np.mean(metrics["avg_sell_trades_count_15s"]) if metrics["avg_sell_trades_count_15s"] else 0,
            "avg_buy_volume_usd_15s": np.mean(metrics["avg_buy_volume_usd_15s"]) if metrics["avg_buy_volume_usd_15s"] else 0,
            "avg_sell_volume_usd_15s": np.mean(metrics["avg_sell_volume_usd_15s"]) if metrics["avg_sell_volume_usd_15s"] else 0,
            "buy_volume_ratio_15s": np.mean(metrics["buy_volume_ratio_15s"]) if metrics["buy_volume_ratio_15s"] else 0,
            "avg_price_surge_15s_pct": np.mean(metrics["price_surge_15s_pct"]) if metrics["price_surge_15s_pct"] else 0,
            "median_price_surge_15s_pct": np.median(metrics["price_surge_15s_pct"]) if metrics["price_surge_15s_pct"] else 0,
            "fomo_surge_above_65_pct": (metrics["fomo_surge_above_65_pct"] / n) * 100,
            "stagnant_0pct_gain_pct": (metrics["stagnant_0pct_gain_pct"] / n) * 100,
            "avg_distinct_buyers_15s": np.mean(metrics["distinct_buyers_count_15s"]) if metrics["distinct_buyers_count_15s"] else 0,
            "gen_ge_4_pct": (sum(1 for g in metrics["generations"] if g >= 4) / n) * 100,
            "avg_generation": np.mean(metrics["generations"]) if metrics["generations"] else 1
        }
        return res

    win_m = extract_15s_metrics(winners)
    dump_m = extract_15s_metrics(dumps)
    flat_m = extract_15s_metrics(flats)

    print("\n==========================================================================")
    print("🔬 POLA PERBANDINGAN 15 DETIK PERTAMA: WINNER VS DUMP/RUG VS FLAT")
    print("==========================================================================")
    print(f"{'Metrik / Indikator 15s':<35} | {'WINNER (Pump)':<15} | {'DUMP (Rug)':<15} | {'FLAT (Mati)':<15}")
    print("-" * 86)
    print(f"{'Total Pool':<35} | {win_m['total_pools']:<15} | {dump_m['total_pools']:<15} | {flat_m['total_pools']:<15}")
    print(f"{'Generasi >= 4 (%)':<35} | {win_m['gen_ge_4_pct']:<14.1f}% | {dump_m['gen_ge_4_pct']:<14.1f}% | {flat_m['gen_ge_4_pct']:<14.1f}%")
    print(f"{'Whale Dump di <= 15s (%)':<35} | {win_m['whale_sell_in_15s_pct']:<14.1f}% | {dump_m['whale_sell_in_15s_pct']:<14.1f}% | {flat_m['whale_sell_in_15s_pct']:<14.1f}%")
    print(f"{'Ada Follower Buyer di <= 15s (%)':<35} | {win_m['has_second_buyer_15s_pct']:<14.1f}% | {dump_m['has_second_buyer_15s_pct']:<14.1f}% | {flat_m['has_second_buyer_15s_pct']:<14.1f}%")
    print(f"{'Waktu Buyer Pertama Masuk':<35} | {win_m['avg_first_follow_buyer_sec']:<12.1f}s | {dump_m['avg_first_follow_buyer_sec']:<12.1f}s | {flat_m['avg_first_follow_buyer_sec']:<12.1f}s")
    print(f"{'Jumlah Transaksi di 15s':<35} | {win_m['avg_trades_count_15s']:<14.1f} | {dump_m['avg_trades_count_15s']:<14.1f} | {flat_m['avg_trades_count_15s']:<14.1f}")
    print(f"{'Jumlah Transaksi BUY di 15s':<35} | {win_m['avg_buy_trades_count_15s']:<14.1f} | {dump_m['avg_buy_trades_count_15s']:<14.1f} | {flat_m['avg_buy_trades_count_15s']:<14.1f}")
    print(f"{'Jumlah Transaksi SELL di 15s':<35} | {win_m['avg_sell_trades_count_15s']:<14.1f} | {dump_m['avg_sell_trades_count_15s']:<14.1f} | {flat_m['avg_sell_trades_count_15s']:<14.1f}")
    print(f"{'Volume BUY Retail ($)':<35} | ${win_m['avg_buy_volume_usd_15s']:<13.1f} | ${dump_m['avg_sell_volume_usd_15s']:<13.1f} | ${flat_m['avg_buy_volume_usd_15s']:<13.1f}")
    print(f"{'Rasio Volume BUY vs SELL (%)':<35} | {win_m['buy_volume_ratio_15s']:<14.1f}% | {dump_m['buy_volume_ratio_15s']:<14.1f}% | {flat_m['buy_volume_ratio_15s']:<14.1f}%")
    print(f"{'Rata-rata Lonjakan Harga (Surge %)':<35} | +{win_m['avg_price_surge_15s_pct']:<13.1f}% | {dump_m['avg_price_surge_15s_pct']:<13.1f}% | +{flat_m['avg_price_surge_15s_pct']:<13.1f}%")
    print(f"{'Median Lonjakan Harga (Surge %)':<35} | +{win_m['median_price_surge_15s_pct']:<13.1f}% | {dump_m['median_price_surge_15s_pct']:<13.1f}% | +{flat_m['median_price_surge_15s_pct']:<13.1f}%")
    print(f"{'Harga Melompat Ekstrem > +65% (%)':<35} | {win_m['fomo_surge_above_65_pct']:<14.1f}% | {dump_m['fomo_surge_above_65_pct']:<14.1f}% | {flat_m['fomo_surge_above_65_pct']:<14.1f}%")
    print(f"{'Harga Diam / Flat 0% (%)':<35} | {win_m['stagnant_0pct_gain_pct']:<14.1f}% | {dump_m['stagnant_0pct_gain_pct']:<14.1f}% | {flat_m['stagnant_0pct_gain_pct']:<14.1f}%")
    print(f"{'Jumlah Pembeli Unik (Wallets)':<35} | {win_m['avg_distinct_buyers_15s']:<14.1f} | {dump_m['avg_distinct_buyers_15s']:<14.1f} | {flat_m['avg_distinct_buyers_15s']:<14.1f}")
    print("==========================================================================")

    # Simpan hasil analisis ke file JSON
    out_data = {
        "winners": win_m,
        "dumps": dump_m,
        "flats": flat_m
    }
    with open("data/pattern_analysis_15s_pump_vs_dump.json", "w") as f:
        json.dump(out_data, f, indent=2)
    print("\nHasil tersimpan di data/pattern_analysis_15s_pump_vs_dump.json")

if __name__ == "__main__":
    main()
