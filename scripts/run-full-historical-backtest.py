import json
from datetime import datetime

def run_backtest():
    with open("data/all_whale_pools_cache.json") as f:
        pools = json.load(f)

    print(f"Loaded {len(pools)} pools from all_whale_pools_cache.json.")

    # We will simulate each pool under 4 strategies:
    # Strat A: Old LateGen (Gen >= 4, Genesis Baseline, Surge 5% - 54%)
    # Strat B: New LateGen (Gen >= 4, Post-Whale Baseline, Whale Conviction <= $150 sell & ret >= 80%, Retail Surge -15% to +35%)
    # Strat C: New All-Gen (Gen >= 1, Post-Whale Baseline, Whale Conviction <= $150 sell & ret >= 80%, Retail Surge -15% to +35%)
    # Strat D: Raw LateGen (Gen >= 4, Enter at 15s unconditionally)

    results = {
        "Strat_A_Old_LateGen": {"trades": [], "wins": 0, "losses": 0, "pnl": 0.0},
        "Strat_B_New_LateGen": {"trades": [], "wins": 0, "losses": 0, "pnl": 0.0},
        "Strat_C_New_AllGen":  {"trades": [], "wins": 0, "losses": 0, "pnl": 0.0},
        "Strat_D_Raw_LateGen": {"trades": [], "wins": 0, "losses": 0, "pnl": 0.0},
    }

    stake = 5.0
    fee = 0.025
    tp_pct = 0.30
    sl_pct = -0.15

    for pool in pools:
        ticks = pool.get("ticks", [])
        if len(ticks) < 2:
            continue

        t0 = pool["t0"]
        p0 = pool["p0"]
        gen = pool.get("generation", 1)
        sym = pool.get("symbol", "UNKNOWN")
        mint = pool.get("mint", "")
        whale_init_holding = pool.get("whale_initial_holding") or ticks[0].get("b", 1)

        # Tick 1 is the spot price right after whale first buy
        p_post_whale = ticks[1]["pu"] if len(ticks) > 1 else p0

        # Find tick at t = 15s (closest tick between t0+12 and t0+18, or first tick >= t0+15)
        ticks_15 = [tk for tk in ticks if 12 <= (tk["t"] - t0) <= 20]
        if not ticks_15:
            # fallback to first tick after t0+15
            ticks_after_15 = [tk for tk in ticks if (tk["t"] - t0) >= 15]
            if not ticks_after_15:
                continue
            tick_15 = ticks_after_15[0]
        else:
            tick_15 = ticks_15[0]

        t_entry = tick_15["t"]
        entry_price = tick_15["pu"]

        # Calculate surges:
        surge_genesis = ((entry_price - p0) / p0) * 100 if p0 > 0 else 0
        surge_post_whale = ((entry_price - p_post_whale) / p_post_whale) * 100 if p_post_whale > 0 else 0

        # Whale activity in 0-15s:
        whale_sells_15s_usd = 0.0
        min_whale_holding_15s = whale_init_holding
        
        for tk in ticks:
            if tk["t"] > t_entry:
                break
            if tk.get("e") == "sell":
                # Check if this sell is from whale (if b decreased or au is logged)
                whale_sells_15s_usd += tk.get("au", 0.0)
            if "b" in tk and tk["b"] < min_whale_holding_15s:
                min_whale_holding_15s = tk["b"]

        whale_retention_15s = min_whale_holding_15s / max(1, whale_init_holding)

        # Determine eligibility for each strategy:
        eligible_A = (gen >= 4) and (5.0 <= surge_genesis <= 54.0)
        
        # Strategy B: New LateGen
        whale_conviction_passed = (whale_sells_15s_usd <= 150.0) and (whale_retention_15s >= 0.80)
        retail_surge_passed = (-15.0 <= surge_post_whale <= 35.0)
        eligible_B = (gen >= 4) and whale_conviction_passed and retail_surge_passed

        # Strategy C: New All-Gen
        eligible_C = (gen >= 1) and whale_conviction_passed and retail_surge_passed

        # Strategy D: Raw LateGen
        eligible_D = (gen >= 4)

        if not (eligible_A or eligible_B or eligible_C or eligible_D):
            continue

        # SIMULATE TRADE OUTCOME from t_entry onwards:
        remaining_ticks = [tk for tk in ticks if tk["t"] > t_entry]
        is_win = False
        exit_pnl = 0.0
        exit_reason = "TIMEOUT_180S"
        exit_price = entry_price

        if not remaining_ticks:
            # no ticks after entry, flat exit
            exit_pnl = -fee
            is_win = False
            exit_reason = "NO_TICKS"
        else:
            for tk in remaining_ticks:
                cur_t = tk["t"]
                cur_p = tk["pu"]
                rel_t = cur_t - t0

                if entry_price <= 0:
                    break

                roi = (cur_p - entry_price) / entry_price

                # Check TP +30%
                if roi >= tp_pct:
                    is_win = True
                    exit_price = entry_price * (1 + tp_pct)
                    exit_pnl = (stake * tp_pct) - (fee * 2)
                    exit_reason = "NET_TP_30%"
                    break

                # Check SL -15%
                if roi <= sl_pct:
                    is_win = False
                    exit_price = entry_price * (1 + sl_pct)
                    exit_pnl = (stake * sl_pct) - (fee * 2)
                    exit_reason = "STOP_LOSS_-15%"
                    break

                # Check Whale Mass Dump (> 50% dump)
                if "b" in tk and tk["b"] < (whale_init_holding * 0.50):
                    is_win = roi > 0
                    exit_price = cur_p
                    exit_pnl = (stake * roi) - (fee * 2)
                    exit_reason = "WHALE_MASS_DUMP_EXIT"
                    break

                # Check Timeout 180s
                if rel_t >= 180:
                    is_win = roi > 0
                    exit_price = cur_p
                    exit_pnl = (stake * roi) - (fee * 2)
                    exit_reason = "TIMEOUT_180S"
                    break

            else:
                # Loop completed without break: exit at last tick price
                last_p = remaining_ticks[-1]["pu"]
                roi = (last_p - entry_price) / entry_price if entry_price > 0 else -1
                is_win = roi > 0
                exit_price = last_p
                exit_pnl = (stake * roi) - (fee * 2)
                exit_reason = "POOL_END"

        trade_info = {
            "sym": sym,
            "gen": gen,
            "mint": mint[:8],
            "entry_p": entry_price,
            "exit_p": exit_price,
            "pnl": exit_pnl,
            "is_win": is_win,
            "reason": exit_reason,
            "surge_gen": surge_genesis,
            "surge_pw": surge_post_whale
        }

        for strat_key, is_elig in [
            ("Strat_A_Old_LateGen", eligible_A),
            ("Strat_B_New_LateGen", eligible_B),
            ("Strat_C_New_AllGen",  eligible_C),
            ("Strat_D_Raw_LateGen", eligible_D),
        ]:
            if is_elig:
                results[strat_key]["trades"].append(trade_info)
                results[strat_key]["pnl"] += exit_pnl
                if is_win:
                    results[strat_key]["wins"] += 1
                else:
                    results[strat_key]["losses"] += 1

    print("\n" + "="*95)
    print("HASIL BACKTEST 501 POOLS (HISTORIS KESELURUHAN)")
    print("="*95)
    print(f"{'Strategi':<30} | {'Trades':<7} | {'Win / Loss':<12} | {'Win Rate':<10} | {'Total PnL ($)':<14} | {'ROI/Trade'}")
    print("-"*95)

    for strat_key, data in results.items():
        t_count = len(data["trades"])
        w = data["wins"]
        l = data["losses"]
        wr = (w / max(1, t_count)) * 100
        pnl = data["pnl"]
        avg_pnl = pnl / max(1, t_count)
        print(f"{strat_key:<30} | {t_count:<7} | {w}W / {l}L{'':<6} | {wr:.1f}%{'':<5} | ${pnl:>+8.2f} USD{'':<3} | ${avg_pnl:>+5.2f}/trade")

    print("="*95)

    # Detailed inspection of Strat B vs Strat A:
    print("\n>>> Perbandingan Langsung: Strat A (Old LateGen) vs Strat B (New LateGen) <<<")
    trades_A = {t["mint"]: t for t in results["Strat_A_Old_LateGen"]["trades"]}
    trades_B = {t["mint"]: t for t in results["Strat_B_New_LateGen"]["trades"]}

    print(f"Total trade di Strat A (Model Lama): {len(trades_A)}")
    print(f"Total trade di Strat B (Model Baru): {len(trades_B)}")
    
    new_in_B = [t for m, t in trades_B.items() if m not in trades_A]
    print(f"Trade BARU yang berhasil ditangkap di Strat B (sebelumnya ditolak di Strat A): {len(new_in_B)}")
    b_wins = sum(1 for t in new_in_B if t["is_win"])
    b_loss = sum(1 for t in new_in_B if not t["is_win"])
    b_pnl = sum(t["pnl"] for t in new_in_B)
    print(f"Hasil Trade Baru tersebut: {b_wins} WIN / {b_loss} LOSS | PnL Bersih: ${b_pnl:+.2f} USD")

    if new_in_B:
        print("\nContoh Koin Baru yang Tertangkap Model Baru:")
        for t in new_in_B[:10]:
            status = "WIN ✅" if t["is_win"] else "LOSS ❌"
            print(f"  - {t['sym']:<10} (Gen {t['gen']}) | PnL: ${t['pnl']:>+5.2f} ({status}) | Surge Gen: {t['surge_gen']:>+5.1f}% | Surge Pasca: {t['surge_pw']:>+5.1f}% | Reason: {t['reason']}")

if __name__ == "__main__":
    run_backtest()
