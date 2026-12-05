import json
import csv
import os
from datetime import datetime, timezone, timedelta

wib_tz = timezone(timedelta(hours=7))

# 1. Load 501 historical pools
with open("data/all_whale_pools_cache.json") as f:
    pools = json.load(f)

print(f"Loaded {len(pools)} pools from all_whale_pools_cache.json")

all_rows = []

for p in pools:
    ticks = p.get("ticks", [])
    if len(ticks) < 2:
        continue

    t0 = p["t0"]
    p0 = p["p0"]
    gen = p.get("generation", 1)
    sym = p.get("symbol", "UNKNOWN")
    mint = p.get("mint", "")
    
    # Format date in WIB
    dt_wib = datetime.fromtimestamp(t0, tz=wib_tz).strftime("%d/%m %H:%M")

    # Whale first buy is tick 0
    t0_tick = ticks[0]
    whale_init_holding = p.get("whale_initial_holding") or t0_tick.get("b", 1)
    whale_sol = p.get("whale_sol") or t0_tick.get("qa", 30.0)
    whale_usd = p.get("whale_usd") or t0_tick.get("au", 2500.0)

    # Post-whale spot price: tick 1 price
    p_post_whale = ticks[1]["pu"] if len(ticks) > 1 else p0

    # Ticks 0 to 15s (excluding tick 0 initial buy)
    ticks_15 = [tk for tk in ticks[1:] if 0 <= (tk["t"] - t0) <= 15]
    b15 = sum(1 for tk in ticks_15 if tk.get("e") == "buy")
    s15 = sum(1 for tk in ticks_15 if tk.get("e") == "sell")
    usd_b15 = sum(tk.get("au", 0.0) for tk in ticks_15 if tk.get("e") == "buy")
    usd_s15 = sum(tk.get("au", 0.0) for tk in ticks_15 if tk.get("e") == "sell")

    # Ticks 0 to 30s (excluding tick 0)
    ticks_30 = [tk for tk in ticks[1:] if 0 <= (tk["t"] - t0) <= 30]
    b30 = sum(1 for tk in ticks_30 if tk.get("e") == "buy")
    s30 = sum(1 for tk in ticks_30 if tk.get("e") == "sell")
    usd_b30 = sum(tk.get("au", 0.0) for tk in ticks_30 if tk.get("e") == "buy")
    usd_s30 = sum(tk.get("au", 0.0) for tk in ticks_30 if tk.get("e") == "sell")

    # Find price at 15s
    # closest tick around 14-18s
    t15_candidates = [tk for tk in ticks if 12 <= (tk["t"] - t0) <= 20]
    if t15_candidates:
        p_15s = t15_candidates[0]["pu"]
    elif ticks_15:
        p_15s = ticks_15[-1]["pu"]
    else:
        p_15s = p_post_whale

    # Surge from genesis vs surge from post-whale
    surge_gen = ((p_15s - p0) / p0) * 100 if p0 > 0 else 0
    surge_pw = ((p_15s - p_post_whale) / p_post_whale) * 100 if p_post_whale > 0 else 0

    # Future ticks after 15s
    future_ticks = [tk for tk in ticks if (tk["t"] - t0) > 15]
    if future_ticks:
        ath = max(tk["pu"] for tk in future_ticks)
    else:
        ath = p_15s

    gain_ath_pw = ((ath - p_post_whale) / p_post_whale) * 100 if p_post_whale > 0 else 0

    # Simulate trade outcome: Entry at p_15s, TP +30%, SL -15%
    hit_tp = False
    hit_sl = False
    exit_reason = "TIMEOUT_180S"
    for tk in future_ticks:
        rel_t = tk["t"] - t0
        roi = (tk["pu"] - p_15s) / p_15s if p_15s > 0 else -1
        if roi >= 0.30:
            hit_tp = True
            exit_reason = "NET_TP_30%"
            break
        if roi <= -0.15:
            hit_sl = True
            exit_reason = "STOP_LOSS_-15%"
            break
        if "b" in tk and tk["b"] < (whale_init_holding * 0.50):
            hit_sl = roi <= 0
            hit_tp = roi >= 0.30
            exit_reason = "WHALE_DUMP_EXIT"
            break
        if rel_t >= 180:
            hit_tp = roi > 0.10
            exit_reason = "TIMEOUT_180S"
            break

    outcome = "WIN ✅ (+30%)" if hit_tp else ("LOSS ❌ (-15%)" if hit_sl else "FLAT / SCRATCH")

    all_rows.append({
        "symbol": sym,
        "generation": gen,
        "date_wib": dt_wib,
        "mint": mint,
        "p0": p0,
        "p_post_whale": p_post_whale,
        "p_15s": p_15s,
        "b15": b15,
        "s15": s15,
        "usd_b15": usd_b15,
        "usd_s15": usd_s15,
        "b30": b30,
        "s30": s30,
        "usd_b30": usd_b30,
        "usd_s30": usd_s30,
        "surge_gen": surge_gen,
        "surge_pw": surge_pw,
        "ath": ath,
        "gain_ath_pw": gain_ath_pw,
        "outcome": outcome,
        "exit_reason": exit_reason
    })

print(f"Computed metrics for {len(all_rows)} pools.")

# Export to CSV
out_csv = "data/full_whale_activity_backtest_500pools.csv"
fieldnames = [
    "symbol", "generation", "date_wib", "mint", "p0", "p_post_whale", "p_15s",
    "b15", "s15", "usd_b15", "usd_s15", "b30", "s30", "usd_b30", "usd_s30",
    "surge_gen", "surge_pw", "ath", "gain_ath_pw", "outcome", "exit_reason"
]
with open(out_csv, "w", newline="") as f:
    writer = csv.DictWriter(f, fieldnames=fieldnames)
    writer.writeheader()
    writer.writerows(all_rows)

print(f"Exported to {out_csv}")
