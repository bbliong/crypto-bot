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

    # Focus on tokens that reached at least Gen 4
    multi_gen_tokens = {k: v for k, v in symbol_groups.items() if len(v) >= 4}

    stake = 20.0
    fee_pct = 1.0

    print(f"\nTotal koin yang mencapai minimal Gen 4: {len(multi_gen_tokens)} koin")

    # Output detailed coin-by-coin data
    all_coin_reports = []

    for sym, mint_list in sorted(multi_gen_tokens.items(), key=lambda x: len(x[1]), reverse=True):
        mint_list.sort(key=lambda x: x["first_time"])
        total_gen = len(mint_list)

        coin_trades = []
        coin_total_pnl = 0.0
        coin_wins = 0
        coin_losses = 0
        coin_blocked = 0

        for idx, m in enumerate(mint_list):
            gen = idx + 1
            if gen < 4:
                continue

            dur_total = m["duration"]
            trades_total = m["trades"]
            evs = m["events"]
            first_buy = m["first_buy"]
            t0 = first_buy.get("t", 0)
            whale_p = float(first_buy.get("pu") or 0)
            t_str = f"{(t0 % 86400 // 3600 + 7) % 24:02d}:{(t0 % 3600) // 60:02d}:{t0 % 60:02d} WIB"

            # Check Grace Window 25s
            if dur_total < 25 or trades_total < 10:
                coin_blocked += 1
                reason = f"Mati kilat <25s ({dur_total}s)" if dur_total < 25 else f"Sepi order ({trades_total} tx)"
                coin_trades.append({
                    "gen": gen,
                    "mint": m["mint"],
                    "time": t_str,
                    "dur": dur_total,
                    "trades": trades_total,
                    "status": "BLOCKED",
                    "reason": f"DITOLAK GRACE 25s ({reason})",
                    "entry_p": 0.0,
                    "exit_p": 0.0,
                    "gain_pct": 0.0,
                    "pnl": 0.0,
                    "exit_time": 0
                })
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
                    exit_p = p
                    break
                elif gain <= -15.0 and not hit_tp and not hit_sl:
                    hit_sl = True
                    hit_time = sec
                    exit_p = p
                    break

            if hit_tp:
                pnl = stake * ((30.0 - fee_pct) / 100.0)
                coin_wins += 1
                status = "WIN"
                reason = f"TP +30% Hit di detik {hit_time}s"
                gain_val = 30.0
            elif hit_sl:
                pnl = stake * ((-15.0 - fee_pct) / 100.0)
                coin_losses += 1
                status = "LOSS"
                reason = f"SL -15% Hit di detik {hit_time}s"
                gain_val = -15.0
            else:
                final_gain = max_gain if max_gain > -900 else 0.0
                net_pct = final_gain - fee_pct
                pnl = stake * (net_pct / 100.0)
                if net_pct >= 0:
                    coin_wins += 1
                    status = "WIN"
                    reason = f"Timeout 180s (Profit {final_gain:+.1f}%)"
                else:
                    coin_losses += 1
                    status = "LOSS"
                    reason = f"Timeout 180s (Drop {final_gain:+.1f}%)"
                gain_val = final_gain
                exit_p = entry_p * (1 + final_gain / 100.0)

            coin_total_pnl += pnl

            coin_trades.append({
                "gen": gen,
                "mint": m["mint"],
                "time": t_str,
                "dur": dur_total,
                "trades": trades_total,
                "status": status,
                "reason": reason,
                "entry_p": entry_p,
                "exit_p": exit_p,
                "gain_pct": gain_val,
                "peak_gain": max_gain,
                "pnl": pnl,
                "exit_time": hit_time
            })

        all_coin_reports.append({
            "symbol": sym,
            "total_gen": total_gen,
            "trades": coin_trades,
            "total_pnl": coin_total_pnl,
            "wins": coin_wins,
            "losses": coin_losses,
            "blocked": coin_blocked
        })

    with open("data/detailed_coin_by_coin_backtest.json", "w") as f:
        json.dump(all_coin_reports, f, indent=2)

    print("\n" + "="*120)
    print("HASIL AUDIT BACKTEST LENGKAP PER KOIN (GEN 4, GEN 5, GEN 6+)")
    print("="*120)

    for c in all_coin_reports:
        print(f"\n🪙 TOKEN: {c['symbol']:<10} | Total Deploy: {c['total_gen']} Generasi | Akumulasi PnL: ${c['total_pnl']:+6.2f} (Wins: {c['wins']}, Loss: {c['losses']}, Rug Ditolak: {c['blocked']})")
        print("-" * 120)
        print(f"  {'GEN':<6} | {'JAM':<12} | {'MINT':<11} | {'DURASI':<8} | {'HARGA ENTRY':<14} | {'STATUS & REASON':<32} | {'ROI %':<10} | {'PNL ($)'}")
        print("-" * 120)
        for t in c["trades"]:
            if t["status"] == "BLOCKED":
                print(f"  Gen {t['gen']:<2} | {t['time']:<12} | {t['mint'][:8]}... | {t['dur']:4d}s   | {'-':<14} | 🛡️ {t['reason']:<30} | {'0.0%':<10} | $  0.00")
            elif t["status"] == "WIN":
                print(f"  Gen {t['gen']:<2} | {t['time']:<12} | {t['mint'][:8]}... | {t['dur']:4d}s   | ${t['entry_p']:<12.8f} | 🟢 {t['reason']:<30} | {t['gain_pct']:+6.1f}%    | ${t['pnl']:+6.2f}")
            else:
                print(f"  Gen {t['gen']:<2} | {t['time']:<12} | {t['mint'][:8]}... | {t['dur']:4d}s   | ${t['entry_p']:<12.8f} | 🔴 {t['reason']:<30} | {t['gain_pct']:+6.1f}%    | ${t['pnl']:+6.2f}")

if __name__ == "__main__":
    main()
