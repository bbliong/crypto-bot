import json
from datetime import datetime, timezone, timedelta

WIB = timezone(timedelta(hours=7))
cutoff_ts = int((datetime.now(timezone.utc) - timedelta(hours=1, minutes=45)).timestamp() * 1000)

with open('data/dryrun-3scenarios-live.json') as f:
    sc = json.load(f)

baseline = sc.get('ap_smartmoney_convergence_30', {})
closed = baseline.get('closedTrades', [])
open_pos = baseline.get('openPositions', [])

recent_trades = [t for t in closed if t.get('openedAt', 0) >= cutoff_ts]

print(f"=== TRADES BASELINE (MASUK DETIK 0 TANPA GRACE) SEJAK 19:26 WIB ===")
print(f"Total Closed Trades: {len(recent_trades)}")
print(f"Total Open Positions: {len(open_pos)}")
print("-" * 90)
print(f"{'Time':<8} | {'Symbol':<10} | {'Mint':<10} | {'ROI %':<8} | {'PnL ($)':<9} | {'Exit Reason'}")
print("-" * 90)

total_pnl = 0.0
wins = 0
losses = 0

for t in recent_trades:
    t_str = datetime.fromtimestamp(t['openedAt']/1000, WIB).strftime('%H:%M:%S')
    roi = t.get('roiPct', 0.0)
    pnl = t.get('realizedPnlUsd', 0.0)
    sym = t.get('symbol', 'UNKNOWN')
    mint = t.get('mint', '')[:8]
    reason = t.get('exitReason', '')
    total_pnl += pnl
    if t.get('isWin', False) or roi > 0:
        wins += 1
    else:
        losses += 1
    print(f"{t_str:<8} | {sym:<10} | {mint:<10} | {roi:>+6.1f}% | ${pnl:>+7.2f} | {reason}")

print("-" * 90)
wr = (wins / len(recent_trades) * 100) if recent_trades else 0
print(f"SUMMARY BASELINE DETIK 0: Wins: {wins} | Losses: {losses} | Win Rate: {wr:.1f}% | Net PnL: ${total_pnl:+.2f}")
