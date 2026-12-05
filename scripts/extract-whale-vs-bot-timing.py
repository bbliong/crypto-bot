#!/usr/bin/env python3
import json
import subprocess

def fmt_time(ts):
    # Convert unix timestamp to WIB (UTC+7)
    wib_ts = ts + 7 * 3600
    hh = (wib_ts // 3600) % 24
    mm = (wib_ts // 60) % 60
    ss = wib_ts % 60
    return f"{hh:02d}:{mm:02d}:{ss:02d} WIB"

def main():
    print("Mengekstrak data transaksi detail timing dari journalctl...")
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

    # Focus on tokens with at least Gen 4
    multi_gen = {k: v for k, v in symbol_groups.items() if len(v) >= 4}

    stake = 20.0
    fee_pct = 1.0

    detailed_timing_rows = []

    for sym, mint_list in sorted(multi_gen.items(), key=lambda x: len(x[1]), reverse=True):
        mint_list.sort(key=lambda x: x["first_time"])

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
            whale_sol = float(first_buy.get("qa") or 0)
            whale_usd = float(first_buy.get("au") or 0)

            whale_time_str = fmt_time(t0)

            # Check Grace Window 25s
            if dur_total < 25 or trades_total < 10:
                reason = f"Mati kilat <25s ({dur_total}s)" if dur_total < 25 else f"Sepi order ({trades_total} tx)"
                detailed_timing_rows.append({
                    "symbol": sym,
                    "gen": gen,
                    "mint": m["mint"],
                    "whale_time": whale_time_str,
                    "whale_price": whale_p,
                    "whale_amount": f"{whale_sol:.0f} SOL (${whale_usd:.0f})",
                    "bot_time": "-",
                    "bot_price": "-",
                    "price_diff": "-",
                    "exit_time": "-",
                    "exit_price": "-",
                    "status": "🛡️ BLOCKED",
                    "result": f"DITOLAK GRACE 25s ({reason})",
                    "pnl": "$0.00"
                })
                continue

            # Bot masuk di detik 25
            evs_25 = [e for e in evs if (e.get('t', 0) - t0) <= 25 and float(e.get('pu') or 0) > 0]
            entry_ev = evs_25[-1] if evs_25 else first_buy
            entry_p = float(entry_ev.get('pu') or whale_p)
            if entry_p <= 0: entry_p = whale_p
            entry_t = entry_ev.get('t', t0 + 25)
            bot_time_str = fmt_time(entry_t)

            diff_pct = ((entry_p - whale_p) / whale_p * 100.0) if whale_p > 0 else 0.0

            post_evs = [e for e in evs if (e.get('t', 0) - t0) > 25 and float(e.get('pu') or 0) > 0]

            hit_tp = False
            hit_sl = False
            hit_time = 0
            exit_p = entry_p
            max_gain = -999.0

            for e in post_evs:
                p = float(e.get('pu') or 0)
                sec = e.get('t', 0) - t0
                if sec > 205: # 25s + 180s hard timeout
                    break
                gain = (p - entry_p) / entry_p * 100.0
                if gain > max_gain: max_gain = gain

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
                exit_time_str = fmt_time(t0 + hit_time)
                status = "🟢 WIN (TP +30%)"
                res_str = f"TP +30% tercapai @ detik {hit_time}s"
            elif hit_sl:
                pnl = stake * ((-15.0 - fee_pct) / 100.0)
                exit_time_str = fmt_time(t0 + hit_time)
                status = "🔴 LOSS (SL -15%)"
                res_str = f"Stop Loss -15% @ detik {hit_time}s"
            else:
                final_gain = max_gain if max_gain > -900 else 0.0
                net_pct = final_gain - fee_pct
                pnl = stake * (net_pct / 100.0)
                exit_p = entry_p * (1 + final_gain / 100.0)
                exit_time_str = fmt_time(t0 + 205)
                if net_pct >= 0:
                    status = "🟢 WIN (TIMEOUT)"
                    res_str = f"Timeout 180s (Profit {final_gain:+.1f}%)"
                else:
                    status = "🔴 LOSS (TIMEOUT)"
                    res_str = f"Timeout 180s (Drop {final_gain:+.1f}%)"

            detailed_timing_rows.append({
                "symbol": sym,
                "gen": gen,
                "mint": m["mint"],
                "whale_time": whale_time_str,
                "whale_price": f"${whale_p:.8f}",
                "whale_amount": f"{whale_sol:.0f} SOL (${whale_usd:.0f})",
                "bot_time": bot_time_str,
                "bot_price": f"${entry_p:.8f}",
                "price_diff": f"{diff_pct:+.1f}%",
                "exit_time": exit_time_str,
                "exit_price": f"${exit_p:.8f}",
                "status": status,
                "result": res_str,
                "pnl": f"${pnl:+.2f}"
            })

    with open("data/whale_vs_bot_timing_comparison.json", "w") as f:
        json.dump(detailed_timing_rows, f, indent=2)

    print(f"Berhasil mengekstrak {len(detailed_timing_rows)} baris data.")

if __name__ == "__main__":
    main()
