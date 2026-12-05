import json
from datetime import datetime

with open('data/dryrun-3scenarios-live.json') as f:
    d = json.load(f)

sc = d.get('ap_pattern15s_30', {})
print('=== AP-PATTERN15S 30% LIVE STATE ===')
print('Realized PnL:', sc.get('realizedPnl'))
print(f"Wins: {sc.get('wins')}, Losses: {sc.get('losses')}, Total: {sc.get('totalTrades')}, WinRate: {sc.get('winRate')}")
print('Available Cash:', sc.get('availableCash'))

print('\n=== ALL CLOSED TRADES ===')
for i, t in enumerate(sc.get('closedTrades', [])):
    dt = datetime.fromtimestamp(t.get('openedAt', 0)/1000)
    sym = t.get('symbol', 'UNKNOWN')
    mint = t.get('mint', '')[:8]
    pnl = t.get('realizedPnlUsd', 0)
    roi = t.get('roiPct', 0)
    reason = t.get('exitReason', '')
    is_win = t.get('isWin', False)
    cash_out = t.get('cashOutlayUsd', 0)
    returned = t.get('totalReturnedUsd', 0)
    print(f"{i+1}. [{dt.strftime('%Y-%m-%d %H:%M:%S')}] {sym} ({mint}...)")
    print(f"   Win: {is_win} | PnL: ${pnl:.2f} | ROI: {roi:.1f}% | Outlay: ${cash_out} | Returned: ${returned:.2f} | Reason: {reason}")
