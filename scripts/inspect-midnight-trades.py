import json
from datetime import datetime, timezone, timedelta

WIB = timezone(timedelta(hours=7))
t0 = 1795280400000

with open('data/dryrun-3scenarios-live.json') as f:
    live = json.load(f)

for k in ['ap_smartmoney_convergence_30_g', 'ap_smartmoney_convergence_30', 'ap_pattern15s_30_g', 'ap_pattern15s_30', 'ap_flash_runner_18']:
    s = live.get(k, {})
    trades = [t for t in s.get('closedTrades', []) if t.get('openedAt', 0) >= t0 or t.get('closedAt', 0) >= t0]
    if trades:
        print(f"\n==========================================================================")
        print(f"🔍 {k} ({len(trades)} trades sejak 00:00 WIB)")
        print(f"==========================================================================")
        for t in trades:
            sym = t.get('tokenSymbol', t.get('symbol', 'UNKNOWN'))
            mint = t.get('mint', '')[:8]
            opened = datetime.fromtimestamp(t['openedAt']/1000, WIB).strftime('%H:%M:%S')
            closed = datetime.fromtimestamp(t.get('closedAt', t['openedAt'])/1000, WIB).strftime('%H:%M:%S')
            roi = t.get('roiPct', 0.0)
            pnl = t.get('realizedPnlUsd', 0.0)
            dur = (t.get('closedAt', t['openedAt']) - t['openedAt']) / 1000
            reason = t.get('reason', t.get('closeReason', t.get('exitReason', 'UNKNOWN')))
            print(f"  [{opened} - {closed}] ({dur:4.1f}s) {sym:<10} [{mint}..] | ROI: {roi:+6.2f}% | PnL: ${pnl:+6.2f} | Reason: {reason}")

