import json
from datetime import datetime, timezone, timedelta

WIB = timezone(timedelta(hours=7))
t0 = 1795280400000 # 2026-11-22 00:00:00 WIB
t0_str = datetime.fromtimestamp(t0/1000, WIB).strftime('%Y-%m-%d %H:%M:%S WIB')
now_str = datetime.now(WIB).strftime('%Y-%m-%d %H:%M:%S WIB')

with open('data/dryrun-3scenarios-live.json') as f:
    live = json.load(f)

# Also check backup from 00:41 WIB for any trades between 00:00 and 00:41 that were reset
backup_trades_sm = {}
try:
    with open('data/backup-dryrun-before-smartwhale-reset-1795282864304.json') as f:
        bak = json.load(f)
    for k in ['ap_smartmoney_convergence_30', 'ap_smartmoney_convergence_30_g']:
        if k in bak:
            b_trades = [t for t in bak[k].get('closedTrades', []) if t.get('openedAt', 0) >= t0]
            backup_trades_sm[k] = b_trades
except Exception as e:
    print("Warning loading backup:", e)

print(f"==========================================================================================")
print(f"📊 REPORT PERFORMA SCENARIOS: BASELINE VS GUARDED (SEJAK JAM 00:00 WIB - {now_str})")
print(f"==========================================================================================")

pairs = [
    ('ap_smartmoney_convergence_30', 'ap_smartmoney_convergence_30_g', 'Smart Money Consensus'),
    ('ap_flash_runner_18', 'ap_flash_runner_18_g', 'Flash Runner 18% (Gen 1-3)'),
    ('ap_golden_rules_30', 'ap_golden_rules_30_g', 'Golden Rules 30% (Gen >= 4)'),
    ('ap_pattern15s_30', 'ap_pattern15s_30_g', 'Pattern 15s (Whale Conviction)'),
    ('ap_trifecta_allgen_30', 'ap_trifecta_allgen_30_g', 'Trifecta All-Gen'),
    ('ap_trifecta_lategen_30', 'ap_trifecta_lategen_30_g', 'Trifecta Late-Gen'),
    ('ap_lategen_30', 'ap_lategen_30_g', 'Late-Gen 30%'),
    ('ap_lategen_moon_100', 'ap_lategen_moon_100_g', 'Late-Gen Moon 100%'),
    ('ap_bluechip_syndicate_30', 'ap_bluechip_syndicate_30_g', 'Bluechip Syndicate')
]

print(f"{'Category / Scenario Pair':<32} | {'Trades':<8} | {'Win/Loss':<9} | {'Win Rate':<8} | {'PnL USD ($)':<12} | {'Avg ROI':<8}")
print("-" * 90)

total_base_trades = 0
total_base_pnl = 0.0
total_guarded_trades = 0
total_guarded_pnl = 0.0

for b_key, g_key, label in pairs:
    # Baseline
    b_sc = live.get(b_key, {})
    b_trades = [t for t in b_sc.get('closedTrades', []) if t.get('openedAt', 0) >= t0 or t.get('closedAt', 0) >= t0]
    b_wins = sum(1 for t in b_trades if t.get('isWin', False) or t.get('roiPct', 0) > 0)
    b_loss = len(b_trades) - b_wins
    b_wr = (b_wins / len(b_trades) * 100) if b_trades else 0.0
    b_pnl = sum(t.get('realizedPnlUsd', 0.0) for t in b_trades)
    b_avg_roi = (sum(t.get('roiPct', 0.0) for t in b_trades) / len(b_trades)) if b_trades else 0.0
    
    # Guarded
    g_sc = live.get(g_key, {})
    g_trades = [t for t in g_sc.get('closedTrades', []) if t.get('openedAt', 0) >= t0 or t.get('closedAt', 0) >= t0]
    g_wins = sum(1 for t in g_trades if t.get('isWin', False) or t.get('roiPct', 0) > 0)
    g_loss = len(g_trades) - g_wins
    g_wr = (g_wins / len(g_trades) * 100) if g_trades else 0.0
    g_pnl = sum(t.get('realizedPnlUsd', 0.0) for t in g_trades)
    g_avg_roi = (sum(t.get('roiPct', 0.0) for t in g_trades) / len(g_trades)) if g_trades else 0.0

    total_base_trades += len(b_trades)
    total_base_pnl += b_pnl
    total_guarded_trades += len(g_trades)
    total_guarded_pnl += g_pnl

    print(f"🔹 {label.upper()}")
    print(f"   [Baseline] {b_key:<20} | {len(b_trades):<8} | {b_wins}/{b_loss:<6} | {b_wr:5.1f}%   | ${b_pnl:+9.2f}  | {b_avg_roi:+6.2f}%")
    print(f"   [Guarded]  {g_key:<20} | {len(g_trades):<8} | {g_wins}/{g_loss:<6} | {g_wr:5.1f}%   | ${g_pnl:+9.2f}  | {g_avg_roi:+6.2f}%")
    print("-" * 90)

print(f"\n🏆 RINGKASAN TOTAL SEJAK JAM 00:00 WIB:")
print(f"   Total BASELINE : {total_base_trades} Trades | PnL: ${total_base_pnl:+.2f} USD")
print(f"   Total GUARDED  : {total_guarded_trades} Trades | PnL: ${total_guarded_pnl:+.2f} USD")
print(f"   Net Gabungan   : {total_base_trades + total_guarded_trades} Trades | PnL: ${total_base_pnl + total_guarded_pnl:+.2f} USD")

