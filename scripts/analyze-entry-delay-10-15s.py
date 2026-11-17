#!/usr/bin/env python3
import json
import subprocess
import os

def main():
    print("Mengekstrak data 55,899 WS events dari journalctl...")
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

    # Filter token dengan whale buy (>= 20 SOL atau >= $1800)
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

    # Sort pools by t0
    whale_pools.sort(key=lambda x: x["t0"])

    # Kelompokkan generasi berdasarkan nama symbol yang berulang
    sym_counts = {}
    for p in whale_pools:
        s = p["symbol"]
        sym_counts[s] = sym_counts.get(s, 0) + 1
        p["generation"] = sym_counts[s]

    print(f"Total Whale Pools valid terdeteksi: {len(whale_pools)}")

    # Uji skenario entry delay
    delays = [10, 12, 15, 20, 25]
    
    results_by_delay = {}
    
    for delay in delays:
        entered_count = 0
        skipped_early_rug = 0
        
        # Outcome stats
        tp30_wins = 0
        tp20_wins = 0
        tp10_wins = 0
        sl15_losses = 0
        timeout_trades = 0
        
        total_pnl_usd = 0.0
        stake = 5.0
        fee_rate = 0.005 # 0.5% per leg = 1% total fee roundtrip ($0.05)
        
        pool_details = []
        
        for p in whale_pools:
            t0 = p["t0"]
            p0 = p["p0"]
            evs = p["events"]
            
            # Cek event sebelum delay
            pre_evs = [e for e in evs if 0 <= (e.get("t", 0) - t0) < delay and float(e.get("pu") or 0) > 0]
            post_evs = [e for e in evs if (e.get("t", 0) - t0) >= delay and float(e.get("pu") or 0) > 0]
            
            # Cek apakah pool sudah mati / rugpull sebelum delay
            is_dead_before_delay = False
            
            # Kriteria mati:
            # 1. Tidak ada tick lagi setelah detik delay (durasi total < delay)
            if p["duration"] < delay or not post_evs:
                is_dead_before_delay = True
            else:
                # 2. Harga di detik delay sudah drop parah (> 70% dari p0)
                p_check = float(post_evs[0].get("pu") or 0)
                if p_check <= p0 * 0.3:
                    is_dead_before_delay = True
            
            if is_dead_before_delay:
                skipped_early_rug += 1
                pool_details.append({
                    "mint": p["mint"],
                    "symbol": p["symbol"],
                    "generation": p["generation"],
                    "entered": False,
                    "reason": f"RUG_BEFORE_{delay}S"
                })
                continue
            
            # Bot Masuk!
            entered_count += 1
            entry_ev = post_evs[0]
            t_entry = entry_ev.get("t", 0)
            p_entry = float(entry_ev.get("pu") or 0)
            entry_delta_pct = ((p_entry - p0) / p0) * 100
            
            # Simulasi jalannya trading setelah masuk
            exit_reason = None
            exit_price = p_entry
            exit_time = t_entry
            
            # Lacak ticks setelah entry
            after_entry_evs = [e for e in post_evs if e.get("t", 0) >= t_entry]
            
            # Breaches counter for SL
            consecutive_sl_ticks = 0
            
            for e in after_entry_evs:
                cur_t = e.get("t", 0)
                cur_p = float(e.get("pu") or 0)
                if cur_p <= 0: continue
                
                cur_gain = ((cur_p - p_entry) / p_entry) * 100
                elapsed = cur_t - t_entry
                
                # Check TP +30%
                if cur_gain >= 30.0:
                    exit_reason = "TP_30%"
                    exit_price = cur_p
                    exit_time = cur_t
                    tp30_wins += 1
                    break
                
                # Check Hard Timeout 180s
                if elapsed >= 180:
                    exit_reason = "TIMEOUT_180S"
                    exit_price = cur_p
                    exit_time = cur_t
                    timeout_trades += 1
                    break
                
                # Check SL -15% with 3 ticks confirmation
                if cur_gain <= -15.0:
                    consecutive_sl_ticks += 1
                    if consecutive_sl_ticks >= 3:
                        exit_reason = "STOP_LOSS_15%"
                        exit_price = cur_p
                        exit_time = cur_t
                        sl15_losses += 1
                        break
                else:
                    consecutive_sl_ticks = 0
            
            # Jika loop selesai tanpa break (misal feed habis)
            if not exit_reason:
                if after_entry_evs:
                    last_ev = after_entry_evs[-1]
                    cur_p = float(last_ev.get("pu") or 0)
                    cur_gain = ((cur_p - p_entry) / p_entry) * 100
                    if cur_gain <= -15.0:
                        exit_reason = "STOP_LOSS_15%"
                        exit_price = cur_p
                        sl15_losses += 1
                    elif cur_gain >= 30.0:
                        exit_reason = "TP_30%"
                        exit_price = cur_p
                        tp30_wins += 1
                    else:
                        exit_reason = "FEED_END"
                        exit_price = cur_p
                        timeout_trades += 1
                else:
                    exit_reason = "NO_FEED"
                    exit_price = p_entry
                    timeout_trades += 1
            
            # Hitung PnL
            gross_return = stake * (exit_price / p_entry)
            fees = stake * fee_rate + gross_return * fee_rate
            net_return = gross_return - fees
            pnl_usd = net_return - stake
            roi_pct = (pnl_usd / stake) * 100
            
            total_pnl_usd += pnl_usd
            
            pool_details.append({
                "mint": p["mint"],
                "symbol": p["symbol"],
                "generation": p["generation"],
                "entered": True,
                "p0": p0,
                "p_entry": p_entry,
                "entry_delta_pct": entry_delta_pct,
                "exit_price": exit_price,
                "exit_reason": exit_reason,
                "pnl_usd": pnl_usd,
                "roi_pct": roi_pct,
                "hold_seconds": exit_time - t_entry
            })
            
        win_count = tp30_wins
        win_rate = (win_count / entered_count * 100) if entered_count > 0 else 0
        
        results_by_delay[delay] = {
            "delay_seconds": delay,
            "total_pools": len(whale_pools),
            "skipped_early_rug": skipped_early_rug,
            "entered_count": entered_count,
            "tp30_wins": tp30_wins,
            "sl15_losses": sl15_losses,
            "timeout_trades": timeout_trades,
            "win_rate": win_rate,
            "total_pnl_usd": total_pnl_usd,
            "pool_details": pool_details
        }
        
    # Tampilkan perbandingan
    print("\n" + "="*85)
    print("📊 HASIL BACKTEST SELURUH TOKEN: ENTRY PADA DETIK 10s s/d 25s PASCA WHALE")
    print("="*85)
    print(f"{'Entry Delay':<12} | {'Skipped Rug':<12} | {'Entered':<9} | {'TP +30%':<9} | {'SL -15%':<9} | {'Win Rate':<10} | {'Total PnL ($5)':<14}")
    print("-" * 85)
    for delay in delays:
        r = results_by_delay[delay]
        pnl_str = f"+${r['total_pnl_usd']:.2f}" if r['total_pnl_usd'] >= 0 else f"-${abs(r['total_pnl_usd']):.2f}"
        print(f"Detik {r['delay_seconds']:>2}s   | {r['skipped_early_rug']:<12} | {r['entered_count']:<9} | {r['tp30_wins']:<9} | {r['sl15_losses']:<9} | {r['win_rate']:>6.1f}%   | {pnl_str:<14}")
    print("="*85)
    
    # Breakdown berdasarkan Generasi untuk detik 10 vs 15 vs 25
    print("\n" + "="*85)
    print("🔬 BREAKDOWN PER GENERASI: DETIK 10s vs 15s vs 25s")
    print("="*85)
    for target_delay in [10, 15, 25]:
        r = results_by_delay[target_delay]
        print(f"\n--- ENTRY DETIK {target_delay}s ---")
        gen_groups = {}
        for d in r["pool_details"]:
            if not d["entered"]: continue
            g = d["generation"]
            if g >= 6: g_lbl = "Gen 6+"
            elif g in [4, 5]: g_lbl = "Gen 4-5"
            else: g_lbl = f"Gen {g}"
            gen_groups.setdefault(g_lbl, []).append(d)
            
        for g_lbl in ["Gen 1", "Gen 2", "Gen 3", "Gen 4-5", "Gen 6+"]:
            items = gen_groups.get(g_lbl, [])
            if not items: continue
            wins = sum(1 for x in items if "TP" in x["exit_reason"])
            losses = sum(1 for x in items if "STOP_LOSS" in x["exit_reason"])
            timeouts = sum(1 for x in items if "TIMEOUT" in x["exit_reason"] or "FEED" in x["exit_reason"])
            pnl = sum(x["pnl_usd"] for x in items)
            wr = (wins / len(items)) * 100 if items else 0
            pnl_s = f"+${pnl:.2f}" if pnl >= 0 else f"-${abs(pnl):.2f}"
            print(f"  {g_lbl:<8}: Trades={len(items):<3} | Wins={wins:<2} | Losses={losses:<2} | Timeout={timeouts:<2} | WR={wr:>5.1f}% | Net PnL={pnl_s}")

    with open("data/entry_delay_10_15_25_analysis.json", "w") as f:
        # Save summary without full events to keep file size reasonable
        save_data = {}
        for delay, res in results_by_delay.items():
            save_data[delay] = {k: v for k, v in res.items() if k != "pool_details"}
            save_data[delay]["pool_summary"] = [
                {k: v for k, v in p.items()} for p in res["pool_details"]
            ]
        json.dump(save_data, f, indent=2)

if __name__ == "__main__":
    main()
