#!/usr/bin/env python3
"""
Side-by-side A/B Comparison Report: Baseline vs Guarded AP Scenarios
P1 Zero-Lag Dump Protector (<100ms) + P2 Pre-Entry Dev/Bundler Gate
"""
import json
import os
import sys
from datetime import datetime, timezone, timedelta

WIB = timezone(timedelta(hours=7))

PAIRS = [
    ("ap_lategen_30", "ap_lategen_30_g", "AP-LATEGEN 30% (Gen 4-5)"),
    ("ap_lategen_moon_100", "ap_lategen_moon_100_g", "AP-LATEGEN-MOON 100% (2x)"),
    ("ap_golden_rules_30", "ap_golden_rules_30_g", "AP-GOLDEN-RULES 30%"),
    ("ap_pattern15s_30", "ap_pattern15s_30_g", "AP-PATTERN15S 30%"),
    ("ap_trifecta_lategen_30", "ap_trifecta_lategen_30_g", "AP-TRIFECTA-LATEGEN 30%"),
    ("ap_trifecta_allgen_30", "ap_trifecta_allgen_30_g", "AP-TRIFECTA-ALLGEN 30%"),
]

def load_data():
    path = "data/dryrun-3scenarios-live.json"
    if not os.path.exists(path):
        print(f"Error: {path} not found.")
        sys.exit(1)
    with open(path) as f:
        return json.load(f)

def main():
    data = load_data()
    now_str = datetime.now(WIB).strftime("%Y-%m-%d %H:%M:%S WIB")

    print("\n" + "=" * 80)
    print(f"⚖️  KOMPARASI HEAD-TO-HEAD: BASELINE vs GUARDED SCENARIOS (A/B TEST)")
    print(f"   Waktu Snapshot : {now_str}")
    print(f"   Fitur Guarded  : P1 Zero-Lag Dump Protector (<100ms) + P2 Pre-Entry Gate")
    print("=" * 80)

    total_base_pnl = 0.0
    total_guard_pnl = 0.0
    total_base_trades = 0
    total_guard_trades = 0
    total_base_wins = 0
    total_guard_wins = 0

    header = f"{'Skenario Pasangan':<26} | {'Baseline (Lama)':<24} | {'Guarded (Baru)':<24}"
    print(header)
    print("-" * 80)

    for b_key, g_key, label in PAIRS:
        b_sc = data.get(b_key, {})
        g_sc = data.get(g_key, {})

        b_pnl = b_sc.get("realizedPnl", 0.0)
        g_pnl = g_sc.get("realizedPnl", 0.0)
        b_w = b_sc.get("wins", 0)
        b_l = b_sc.get("losses", 0)
        g_w = g_sc.get("wins", 0)
        g_l = g_sc.get("losses", 0)
        b_trades = b_w + b_l
        g_trades = g_w + g_l
        b_wr = (b_w / b_trades * 100) if b_trades > 0 else 0.0
        g_wr = (g_w / g_trades * 100) if g_trades > 0 else 0.0

        b_pos = len(b_sc.get("openPositions", []))
        g_pos = len(g_sc.get("openPositions", []))

        total_base_pnl += b_pnl
        total_guard_pnl += g_pnl
        total_base_trades += b_trades
        total_guard_trades += g_trades
        total_base_wins += b_w
        total_guard_wins += g_w

        b_str = f"PnL: ${b_pnl:+.2f} ({b_w}W/{b_l}L, {b_wr:.0f}%) [{b_pos} open]"
        g_str = f"PnL: ${g_pnl:+.2f} ({g_w}W/{g_l}L, {g_wr:.0f}%) [{g_pos} open]"

        print(f"{label:<26} | {b_str:<24} | {g_str:<24}")

        # Check guarded dump exits in closed trades
        g_dump_exits = [t for t in g_sc.get("closedTrades", []) if "GUARDED_ZERO_LAG" in t.get("exitReason", "")]
        if g_dump_exits:
            for t in g_dump_exits[-2:]:
                print(f"   🛡️ [P1 EXIT] {t.get('symbol')}: {t.get('exitReason')} | PnL: ${t.get('netPnlUsd', 0):+.2f}")

    print("-" * 80)
    base_tot_wr = (total_base_wins / total_base_trades * 100) if total_base_trades > 0 else 0.0
    guard_tot_wr = (total_guard_wins / total_guard_trades * 100) if total_guard_trades > 0 else 0.0

    print(f"{'TOTAL PORTFOLIO':<26} | PnL: ${total_base_pnl:+.2f} ({total_base_wins}W/{total_base_trades-total_base_wins}L, {base_tot_wr:.0f}%)   | PnL: ${total_guard_pnl:+.2f} ({total_guard_wins}W/{total_guard_trades-total_guard_wins}L, {guard_tot_wr:.0f}%)")
    diff = total_guard_pnl - total_base_pnl
    print(f"\n💡 Alpha Keunggulan Guarded : ${diff:+.2f} ({'LEBIH BAIK' if diff >= 0 else 'LEBIH RENDAH'})")
    print("=" * 80 + "\n")

if __name__ == "__main__":
    main()
