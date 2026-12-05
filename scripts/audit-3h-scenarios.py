import json
from datetime import datetime, timezone, timedelta

WIB = timezone(timedelta(hours=7))
cutoff_ms = int((datetime.now(timezone.utc) - timedelta(hours=3, minutes=10)).timestamp() * 1000)
cutoff_str = datetime.fromtimestamp(cutoff_ms/1000, WIB).strftime('%Y-%m-%d %H:%M:%S WIB')

with open('data/dryrun-3scenarios-live.json') as f:
    sc = json.load(f)

print(f"=== AUDIT PERFORMA SCENARIOS 3 JAM TERAKHIR (SEJAK {cutoff_str}) ===")

active_keys = [k for k in sc if k.startswith('ap_')]

total_trades_3h = 0
total_pnl_3h = 0.0
summary_3h = []

for k in sorted(active_keys):
    s = sc[k]
    closed = s.get('closedTrades', [])
    open_pos = s.get('openPositions', [])
    
    trades_3h = [t for t in closed if t.get('openedAt', 0) >= cutoff_ms or t.get('closedAt', 0) >= cutoff_ms]
    
    w_3h = sum(1 for t in trades_3h if t.get('isWin', False) or t.get('roiPct', 0) > 0)
    l_3h = len(trades_3h) - w_3h
    pnl_3h = sum(t.get('realizedPnlUsd', 0.0) for t in trades_3h)
    wr_3h = (w_3h / len(trades_3h) * 100) if trades_3h else 0.0
    
    total_trades_3h += len(trades_3h)
    total_pnl_3h += pnl_3h
    
    summary_3h.append({
        'key': k,
        'name': s.get('name', '')[:35],
        'trades_3h': len(trades_3h),
        'w_3h': w_3h,
        'l_3h': l_3h,
        'wr_3h': wr_3h,
        'pnl_3h': pnl_3h,
        'open_pos': len(open_pos),
        'total_trades_all': s.get('totalTrades', 0),
        'total_pnl_all': s.get('realizedPnl', 0.0),
        'trades': trades_3h,
        'open_list': open_pos
    })

print(f"{'Scenario Key':<30} | {'Trades 3h':<9} | {'W/L 3h':<7} | {'WR 3h%':<7} | {'PnL 3h ($)':<11} | {'Open':<5} | {'PnL Total ($)'}")
print('-' * 95)
for item in summary_3h:
    print(f"{item['key']:<30} | {item['trades_3h']:<9} | {item['w_3h']}/{item['l_3h']:<5} | {item['wr_3h']:>6.1f}% | ${item['pnl_3h']:>10.2f} | {item['open_pos']:<5} | ${item['total_pnl_all']:>10.2f}")

print('-' * 95)
print(f"TOTAL TRANSAKSI 3 JAM TERAKHIR: {total_trades_3h} Trades | PnL 3 JAM: ${total_pnl_3h:+.2f} USD")
