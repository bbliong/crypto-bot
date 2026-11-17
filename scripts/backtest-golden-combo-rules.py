#!/usr/bin/env python3
import json
import subprocess

def main():
    print("Mengekstrak seluruh WS events untuk backtest Golden Rules Matrix...")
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
                })

    pools.sort(key=lambda x: x["t0"])

    sym_counts = {}
    for p in pools:
        s = p["symbol"]
        sym_counts[s] = sym_counts.get(s, 0) + 1
        p["generation"] = sym_counts[s]

    stake = 5.0
    fee_rate = 0.005 # 0.5% per leg = 1% roundtrip ($0.05 on $5)

    # Variasi Backtest yang akan diuji:
    # 1. STRICT COMBO: Gen >= 4 + Ada Buyer <= 15s + Gain 15s >= +5% + FOMO Cap <= +65%
    # 2. RELAXED COMBO: Gen >= 3 + Ada Buyer <= 15s + Gain 15s >= +5% + FOMO Cap <= +65%
    # 3. UNIVERSAL COMBO (Semua Generasi): Ada Buyer <= 15s + Gain 15s >= +5% + FOMO Cap <= +65%

    combos = [
        {
            "name": "🎯 STRICT COMBO (Gen >= 4 + Buyer 15s + Gain >= 5% + FOMO <= 65%)",
            "gen_min": 4,
            "min_gain_15s": 5.0,
            "max_fomo_cap": 65.0
        },
        {
            "name": "🔥 RELAXED COMBO (Gen >= 3 + Buyer 15s + Gain >= 5% + FOMO <= 65%)",
            "gen_min": 3,
            "min_gain_15s": 5.0,
            "max_fomo_cap": 65.0
        },
        {
            "name": "🌐 UNIVERSAL COMBO (Semua Gen + Buyer 15s + Gain >= 5% + FOMO <= 65%)",
            "gen_min": 1,
            "min_gain_15s": 5.0,
            "max_fomo_cap": 65.0
        }
    ]

    for combo in combos:
        entered_trades = []
        skipped_count = 0
        
        for p in pools:
            t0 = p["t0"]
            p0 = p["p0"]
            evs = p["events"]
            gen = p["generation"]

            # Filter 1: Generasi
            if gen < combo["gen_min"]:
                skipped_count += 1
                continue

            # Observasi 15s pertama
            evs_15s = [e for e in evs if 0 <= (e.get("t", 0) - t0) <= 15 and float(e.get("pu") or 0) > 0]
            
            # Filter 2: Ada transaksi pembeli lanjutan sebelum detik 15 (bukan hanya first buy)
            if len(evs_15s) <= 1:
                skipped_count += 1
                continue

            # Harga di detik 15
            p_15s = float(evs_15s[-1].get("pu"))
            gain_15s = ((p_15s - p0) / p0) * 100

            # Filter 3: Gain di detik 15 >= +5% (Early Surge)
            if gain_15s < combo["min_gain_15s"]:
                skipped_count += 1
                continue

            # Filter 4: FOMO Cap (Harga tidak boleh sudah melompat > +65% di atas whale)
            if gain_15s > combo["max_fomo_cap"]:
                skipped_count += 1
                continue

            # --- LOLOS SEMUA FILTER -> BOT MASUK DI DETIK 15! ---
            t_entry = evs_15s[-1].get("t", 0)
            p_entry = p_15s

            # Lacak trading setelah detik 15
            after_entry = [e for e in evs if e.get("t", 0) >= t_entry and float(e.get("pu") or 0) > 0]
            
            exit_reason = None
            exit_price = p_entry
            exit_time = t_entry
            consecutive_sl = 0

            for e in after_entry:
                cur_t = e.get("t", 0)
                cur_p = float(e.get("pu") or 0)
                elapsed = cur_t - t_entry
                gain_from_entry = ((cur_p - p_entry) / p_entry) * 100

                # TP +30%
                if gain_from_entry >= 30.0:
                    exit_reason = "TP_30%"
                    exit_price = cur_p
                    exit_time = cur_t
                    break

                # Hard Timeout 180s
                if elapsed >= 180:
                    exit_reason = "TIMEOUT_180S"
                    exit_price = cur_p
                    exit_time = cur_t
                    break

                # Stop Loss -15% dengan konfirmasi 3-tick
                if gain_from_entry <= -15.0:
                    consecutive_sl += 1
                    if consecutive_sl >= 3:
                        exit_reason = "STOP_LOSS_15%"
                        exit_price = cur_p
                        exit_time = cur_t
                        break
                else:
                    consecutive_sl = 0

            if not exit_reason:
                if after_entry:
                    last_p = float(after_entry[-1].get("pu") or 0)
                    last_g = ((last_p - p_entry) / p_entry) * 100
                    if last_g <= -15.0:
                        exit_reason = "STOP_LOSS_15%"
                        exit_price = last_p
                    elif last_g >= 30.0:
                        exit_reason = "TP_30%"
                        exit_price = last_p
                    else:
                        exit_reason = "TIMEOUT_180S"
                        exit_price = last_p
                else:
                    exit_reason = "TIMEOUT_180S"
                    exit_price = p_entry

            # PnL Calculation
            gross = stake * (exit_price / p_entry)
            fees = stake * fee_rate + gross * fee_rate
            net = gross - fees
            pnl_usd = net - stake
            roi_pct = (pnl_usd / stake) * 100

            entered_trades.append({
                "mint": p["mint"],
                "symbol": p["symbol"],
                "generation": gen,
                "t_entry": t_entry,
                "p_entry": p_entry,
                "gain_15s": gain_15s,
                "exit_price": exit_price,
                "exit_reason": exit_reason,
                "pnl_usd": pnl_usd,
                "roi_pct": roi_pct,
                "hold_sec": exit_time - t_entry
            })

        wins = [t for t in entered_trades if "TP" in t["exit_reason"]]
        losses = [t for t in entered_trades if "STOP_LOSS" in t["exit_reason"]]
        timeouts = [t for t in entered_trades if "TIMEOUT" in t["exit_reason"]]
        
        n = len(entered_trades)
        wr = (len(wins) / n * 100) if n > 0 else 0
        total_pnl = sum(t["pnl_usd"] for t in entered_trades)
        avg_roi = sum(t["roi_pct"] for t in entered_trades) / n if n > 0 else 0

        print("\n" + "="*85)
        print(f"📊 {combo['name']}")
        print("="*85)
        print(f"Total Sinyal Lolos Masuk : {n} token (dari 488 total pool)")
        print(f"Sinyal Ditolak (Skip)    : {skipped_count} token")
        print(f"🟢 Menang (TP +30%)      : {len(wins)} trade ({len(wins)/n*100:.1f}%)" if n else "")
        print(f"🔴 Kalah (SL -15%)       : {len(losses)} trade ({len(losses)/n*100:.1f}%)" if n else "")
        print(f"⏱️ Timeout / Flat        : {len(timeouts)} trade ({len(timeouts)/n*100:.1f}%)" if n else "")
        print(f"🏆 WIN RATE AKHIR        : {wr:.1f}%")
        print(f"💰 TOTAL PROFIT BERSIH   :")
        print(f"   - Modal $5 / trade    : {'+' if total_pnl >= 0 else ''}${total_pnl:.2f}")
        print(f"   - Modal $10 / trade   : {'+' if total_pnl >= 0 else ''}${total_pnl*2:.2f}")
        print(f"   - Modal $20 / trade   : {'+' if total_pnl >= 0 else ''}${total_pnl*4:.2f}")
        print(f"📈 Rata-rata ROI Bersih  : {avg_roi:+.1f}%")
        print("="*85)

        if combo["gen_min"] == 4:
            print("\n📋 DAFTAR RINCIAN TRADE YANG LOLOS PADA STRICT COMBO:")
            print(f"{'Token':<12} | {'Gen':<5} | {'Gain 15s':<10} | {'Hasil':<14} | {'Hold (s)':<9} | {'Net PnL ($5)':<12}")
            print("-" * 75)
            for t in entered_trades:
                pnl_s = f"+${t['pnl_usd']:.2f}" if t['pnl_usd'] >= 0 else f"-${abs(t['pnl_usd']):.2f}"
                print(f"{t['symbol']:<12} | G{t['generation']:<4} | {t['gain_15s']:+6.1f}%    | {t['exit_reason']:<14} | {t['hold_sec']:<9} | {pnl_s:<12}")

if __name__ == "__main__":
    main()
