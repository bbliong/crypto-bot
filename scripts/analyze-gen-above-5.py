#!/usr/bin/env python3
import json
import subprocess

def main():
    print("Mengekstrak data transaksi GMGN dari journalctl...")
    cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-08 00:00:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
    res = subprocess.run(cmd, stdout=subprocess.PIPE, text=True)

    events = []
    for line in res.stdout.split("\n"):
        if "Raw: " in line:
            try:
                raw_json = line[line.index("Raw: ") + 5:].strip()
                data = json.loads(raw_json)
                events.append(data)
            except:
                pass

    tokens = {}
    for e in events:
        mint = e.get("a")
        if not mint: continue
        tokens.setdefault(mint, []).append(e)

    high_conviction = {}
    for mint, evs in tokens.items():
        evs.sort(key=lambda x: x.get("t", 0))
        first_buy = next((e for e in evs if e.get("e") == "buy"), None)
        if first_buy and (float(first_buy.get("qa") or 0) >= 20 or float(first_buy.get("au") or 0) >= 1800):
            sym = first_buy.get("bs") or first_buy.get("bn") or mint[:8]
            high_conviction[mint] = {
                "mint": mint,
                "symbol": sym,
                "first_time": first_buy.get("t", 0),
                "first_buy": first_buy,
                "duration": evs[-1].get("t", 0) - first_buy.get("t", 0),
                "trades": len(evs),
                "events": evs
            }

    symbol_groups = {}
    for mint, info in high_conviction.items():
        symbol_groups.setdefault(info["symbol"], []).append(info)

    # Filter only tokens with total generations >= 6
    mega_tokens = {k: v for k, v in symbol_groups.items() if len(v) >= 6}

    print("\n" + "="*115)
    print(f"ANALISIS LENGKAP KOIN MEGA-GENERASI (TOTAL GEN >= 6) — TOTAL {len(mega_tokens)} SIMBOL KOIN")
    print("KITA CEK APAKAH RUGPULL ATAU RUNNER DI GEN 4, 5, 6, 7, 8, 9, 10 DENGAN RULES LATEGEN")
    print("="*115)

    stake = 20.0
    fee_pct = 1.0

    stats_per_gen = {}
    for g in range(4, 11):
        stats_per_gen[g] = {"total_pools": 0, "filtered_rug": 0, "traded": 0, "tp_win": 0, "sl_loss": 0, "timeout": 0, "pnl": 0.0}

    for sym, mint_list in sorted(mega_tokens.items(), key=lambda x: len(x[1]), reverse=True):
        mint_list.sort(key=lambda x: x["first_time"])
        total_gen = len(mint_list)
        print(f"\n🪙 SIMBOL: {sym:<12} (Total {total_gen} Kolam/Generasi Diluncurkan Dev)")
        print("-" * 115)
        print(f"{'GEN':<6} | {'MINT':<11} | {'DURASI':<8} | {'TRADES':<7} | {'PEAK GAIN':<10} | {'STATUS EKSEKUSI':<24} | {'HASIL & ALASAN'}")
        print("-" * 115)

        for idx, m in enumerate(mint_list):
            gen = idx + 1
            if gen < 4:
                continue

            stats_per_gen[gen]["total_pools"] += 1

            dur_total = m["duration"]
            trades_total = m["trades"]
            evs = m["events"]
            first_buy = m["first_buy"]
            t0 = first_buy.get("t", 0)
            whale_p = float(first_buy.get("pu") or 0)

            # Aturan Grace Window 25 Detik:
            # 1. Koin harus hidup minimal 25s (dur >= 25s)
            # 2. Transaksi minimal 10 trades di 25 detik pertama (ada likuiditas riil)
            if dur_total < 25 or trades_total < 10:
                stats_per_gen[gen]["filtered_rug"] += 1
                reason = f"Mati kilat < 25s (Dur: {dur_total}s)" if dur_total < 25 else f"Sepi order ({trades_total} trades)"
                print(f"Gen {gen:<2} | {m['mint'][:8]}... | {dur_total:4d}s   | {trades_total:5d} | {'-':<10} | 🛡️ BLOCKED (GRACE 25s)    | ⛔ Terhindar Rugpull! ({reason})")
                continue

            # Masuk di detik 25
            evs_25 = [e for e in evs if (e.get('t', 0) - t0) <= 25 and float(e.get('pu') or 0) > 0]
            entry_ev = evs_25[-1] if evs_25 else first_buy
            entry_p = float(entry_ev.get('pu') or whale_p)
            if entry_p <= 0: entry_p = whale_p

            post_evs = [e for e in evs if (e.get('t', 0) - t0) > 25 and float(e.get('pu') or 0) > 0]

            hit_tp = False
            hit_sl = False
            hit_time = 0
            max_gain = -999.0
            min_gain = 999.0

            for e in post_evs:
                p = float(e.get('pu') or 0)
                sec = e.get('t', 0) - t0
                if sec > 205: # 25s + 180s hard timeout
                    break
                gain = (p - entry_p) / entry_p * 100.0

                if gain > max_gain: max_gain = gain
                if gain < min_gain: min_gain = gain

                if gain >= 30.0 and not hit_tp and not hit_sl:
                    hit_tp = True
                    hit_time = sec
                    break
                elif gain <= -15.0 and not hit_tp and not hit_sl:
                    hit_sl = True
                    hit_time = sec
                    break

            stats_per_gen[gen]["traded"] += 1

            if hit_tp:
                pnl = stake * ((30.0 - fee_pct) / 100.0)
                stats_per_gen[gen]["tp_win"] += 1
                stats_per_gen[gen]["pnl"] += pnl
                status = f"🟢 WIN TP +30% (@{hit_time}s)"
                keterangan = f"Cuan TP +30% tercapai! (Peak: {max_gain:+.1f}%)"
            elif hit_sl:
                pnl = stake * ((-15.0 - fee_pct) / 100.0)
                stats_per_gen[gen]["sl_loss"] += 1
                stats_per_gen[gen]["pnl"] += pnl
                status = f"🔴 LOSS SL -15% (@{hit_time}s)"
                keterangan = f"Kena Stop Loss -15% (Min: {min_gain:+.1f}%)"
            else:
                final_gain = max_gain if max_gain > -900 else 0.0
                net_pct = final_gain - fee_pct
                pnl = stake * (net_pct / 100.0)
                if net_pct >= 0:
                    stats_per_gen[gen]["tp_win"] += 1
                    status = f"🟡 TIMEOUT WIN ({final_gain:+.1f}%)"
                else:
                    stats_per_gen[gen]["timeout"] += 1
                    status = f"🟡 TIMEOUT EXIT ({final_gain:+.1f}%)"
                stats_per_gen[gen]["pnl"] += pnl
                keterangan = f"Keluar di 180s Timeout (Peak: {final_gain:+.1f}%)"

            print(f"Gen {gen:<2} | {m['mint'][:8]}... | {dur_total:4d}s   | {trades_total:5d} | {max_gain:+6.1f}%    | {status:<24} | {keterangan} [PnL: ${pnl:+.2f}]")

    print("\n" + "="*115)
    print("REKAPITULASI HASIL TRADING PER GENERASI (UNTUK KOIN DENGAN GENERASI >= 6)")
    print("="*115)
    print(f"{'GENERASI':<10} | {'TOTAL POOL':<12} | {'BLOCKED RUG (25s)':<18} | {'OPEN TRADES':<12} | {'WINS (TP)':<10} | {'LOSS (SL)':<10} | {'WIN RATE':<10} | {'NET PNL ($)'}")
    print("-" * 115)

    for g in range(4, 11):
        d = stats_per_gen[g]
        if d["total_pools"] == 0: continue
        wr = (d["tp_win"] / d["traded"] * 100.0) if d["traded"] > 0 else 0.0
        print(f"Gen {g:<6} | {d['total_pools']:<12} | {d['filtered_rug']:<18} | {d['traded']:<12} | {d['tp_win']:<10} | {d['sl_loss']+d['timeout']:<10} | {wr:6.1f}%   | ${d['pnl']:+8.2f}")

if __name__ == "__main__":
    main()
