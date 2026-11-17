#!/usr/bin/env python3
import json
import subprocess

def main():
    print("Mengekstrak seluruh data WS events dari journalctl...")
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
            p0 = float(first_buy.get("pu") or 0) # Harga setelah whale masuk (post-whale buy)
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

    stake = 5.0
    fee_rate = 0.005 # 0.5% per leg = 1% roundtrip

    token_results = []

    for p in whale_pools:
        t0 = p["t0"]
        p0 = p["p0"] # Harga saat bot masuk di detik yang sama setelah whale buy
        evs = p["events"]

        # Ambil ticks dalam rentang 0 s/d 10 detik
        evs_10s = [e for e in evs if 0 <= (e.get("t", 0) - t0) <= 10 and float(e.get("pu") or 0) > 0]
        # Ambil ticks dalam rentang 0 s/d 15 detik
        evs_15s = [e for e in evs if 0 <= (e.get("t", 0) - t0) <= 15 and float(e.get("pu") or 0) > 0]

        # Harga di detik 10 (tick terakhir sebelum/tepat di 10s)
        p_10s = float(evs_10s[-1].get("pu")) if evs_10s else p0
        t_10s_actual = (evs_10s[-1].get("t", 0) - t0) if evs_10s else 0
        roi_10s = ((p_10s - p0) / p0) * 100

        # Harga di detik 15 (tick terakhir sebelum/tepat di 15s)
        p_15s = float(evs_15s[-1].get("pu")) if evs_15s else p_10s
        t_15s_actual = (evs_15s[-1].get("t", 0) - t0) if evs_15s else t_10s_actual
        roi_15s = ((p_15s - p0) / p0) * 100

        # Peak & Drawdown dalam 0-15s
        prices_15s = [float(e.get("pu")) for e in evs_15s if float(e.get("pu") or 0) > 0]
        if prices_15s:
            max_p_15s = max(prices_15s)
            min_p_15s = min(prices_15s)
            peak_gain_15s = ((max_p_15s - p0) / p0) * 100
            max_dd_15s = ((min_p_15s - p0) / p0) * 100
        else:
            peak_gain_15s = 0.0
            max_dd_15s = 0.0

        # Cek apakah terjadi dump/rugpull instan dalam 0-15s (harga drop > 50% atau durasi < 15s)
        is_quick_rug = (p["duration"] < 15) or (min_p_15s < p0 * 0.4 if prices_15s else False)

        # Hitung net PnL di detik 10s ($5 stake)
        gross_10s = stake * (p_10s / p0)
        net_10s = gross_10s * (1 - fee_rate) - (stake * fee_rate)
        pnl_10s = net_10s - stake

        # Hitung net PnL di detik 15s ($5 stake)
        gross_15s = stake * (p_15s / p0)
        net_15s = gross_15s * (1 - fee_rate) - (stake * fee_rate)
        pnl_15s = net_15s - stake

        token_results.append({
            "mint": p["mint"],
            "symbol": p["symbol"],
            "generation": p["generation"],
            "t0": t0,
            "p0": p0,
            "p_10s": p_10s,
            "roi_10s": roi_10s,
            "pnl_10s": pnl_10s,
            "p_15s": p_15s,
            "roi_15s": roi_15s,
            "pnl_15s": pnl_15s,
            "peak_gain_15s": peak_gain_15s,
            "max_dd_15s": max_dd_15s,
            "is_quick_rug": is_quick_rug,
            "duration": p["duration"],
            "has_ticks_10s": len(evs_10s) > 1,
            "has_ticks_15s": len(evs_15s) > 1
        })

    # Summary Stats
    total = len(token_results)
    
    # Detik 10s
    profit_10s = [t for t in token_results if t["pnl_10s"] > 0]
    loss_10s = [t for t in token_results if t["pnl_10s"] < 0]
    even_10s = [t for t in token_results if t["pnl_10s"] == 0]
    total_pnl_10s = sum(t["pnl_10s"] for t in token_results)
    avg_roi_10s = sum(t["roi_10s"] for t in token_results) / total

    # Detik 15s
    profit_15s = [t for t in token_results if t["pnl_15s"] > 0]
    loss_15s = [t for t in token_results if t["pnl_15s"] < 0]
    even_15s = [t for t in token_results if t["pnl_15s"] == 0]
    total_pnl_15s = sum(t["pnl_15s"] for t in token_results)
    avg_roi_15s = sum(t["roi_15s"] for t in token_results) / total

    # Quick Rugs in 0-15s
    quick_rugs = [t for t in token_results if t["is_quick_rug"]]

    print("\n" + "="*85)
    print("📊 HASIL ANALISIS SEMUA TOKEN: ENTRY BERSAMA WHALE (DETIK 0) & HOLD 10-15 DETIK")
    print("="*85)
    print(f"Total Token/Pool Dianalisis : {total}")
    print(f"Modal Entry per Token        : ${stake:.2f} (Paper standard)")
    print(f"Fee AMM Roundtrip            : 1.0% ($0.05)")
    print("-" * 85)
    print(f"📈 HASIL JIKA KELUAR DI DETIK 10 (HOLD 10 DETIK):")
    print(f"   - Token UNTUNG (Profit)   : {len(profit_10s)} token ({len(profit_10s)/total*100:.1f}%)")
    print(f"   - Token RUGI (Loss)       : {len(loss_10s)} token ({len(loss_10s)/total*100:.1f}%)")
    print(f"   - Token IMPAS / FLAT      : {len(even_10s)} token ({len(even_10s)/total*100:.1f}%)")
    print(f"   - Rata-rata ROI Bersih    : {avg_roi_10s:+.2f}%")
    print(f"   - Total Net PnL ($5/koin) : {'+' if total_pnl_10s >= 0 else ''}${total_pnl_10s:.2f}")
    print("-" * 85)
    print(f"📈 HASIL JIKA KELUAR DI DETIK 15 (HOLD 15 DETIK):")
    print(f"   - Token UNTUNG (Profit)   : {len(profit_15s)} token ({len(profit_15s)/total*100:.1f}%)")
    print(f"   - Token RUGI (Loss)       : {len(loss_15s)} token ({len(loss_15s)/total*100:.1f}%)")
    print(f"   - Token IMPAS / FLAT      : {len(even_15s)} token ({len(even_15s)/total*100:.1f}%)")
    print(f"   - Rata-rata ROI Bersih    : {avg_roi_15s:+.2f}%")
    print(f"   - Total Net PnL ($5/koin) : {'+' if total_pnl_15s >= 0 else ''}${total_pnl_15s:.2f}")
    print("-" * 85)
    print(f"🚨 RISIKO RUGPULL KILAT (0-15s):")
    print(f"   - Token mati/dump < 15s   : {len(quick_rugs)} token ({len(quick_rugs)/total*100:.1f}%)")
    print("="*85)

    # Breakdown per Generasi
    print("\n🔬 BREAKDOWN PER GENERASI (HOLD 10s vs 15s):")
    print("-" * 85)
    print(f"{'Generasi':<10} | {'Total':<6} | {'WR @ 10s':<10} | {'PnL @ 10s':<12} | {'WR @ 15s':<10} | {'PnL @ 15s':<12} | {'Quick Rugs':<10}")
    print("-" * 85)

    gen_map = {"Gen 1": [], "Gen 2": [], "Gen 3": [], "Gen 4-5": [], "Gen 6+": []}
    for t in token_results:
        g = t["generation"]
        if g >= 6: gen_map["Gen 6+"].append(t)
        elif g in [4, 5]: gen_map["Gen 4-5"].append(t)
        else: gen_map[f"Gen {g}"].append(t)

    for g_lbl, items in gen_map.items():
        if not items: continue
        n = len(items)
        w10 = sum(1 for x in items if x["pnl_10s"] > 0)
        pnl10 = sum(x["pnl_10s"] for x in items)
        w15 = sum(1 for x in items if x["pnl_15s"] > 0)
        pnl15 = sum(x["pnl_15s"] for x in items)
        rugs = sum(1 for x in items if x["is_quick_rug"])
        
        pnl10_s = f"+${pnl10:.2f}" if pnl10 >= 0 else f"-${abs(pnl10):.2f}"
        pnl15_s = f"+${pnl15:.2f}" if pnl15 >= 0 else f"-${abs(pnl15):.2f}"
        
        print(f"{g_lbl:<10} | {n:<6} | {w10/n*100:>6.1f}%   | {pnl10_s:<12} | {w15/n*100:>6.1f}%   | {pnl15_s:<12} | {rugs} koin")
    print("="*85)

    with open("data/whale_entry_hold_10_15s_analysis.json", "w") as f:
        json.dump({
            "total_pools": total,
            "stake_usd": stake,
            "detik_10s": {
                "profit_count": len(profit_10s),
                "loss_count": len(loss_10s),
                "even_count": len(even_10s),
                "win_rate": len(profit_10s)/total*100,
                "total_pnl_usd": total_pnl_10s,
                "avg_roi_pct": avg_roi_10s
            },
            "detik_15s": {
                "profit_count": len(profit_15s),
                "loss_count": len(loss_15s),
                "even_count": len(even_15s),
                "win_rate": len(profit_15s)/total*100,
                "total_pnl_usd": total_pnl_15s,
                "avg_roi_pct": avg_roi_15s
            },
            "quick_rug_count": len(quick_rugs),
            "tokens": token_results
        }, f, indent=2)

if __name__ == "__main__":
    main()
