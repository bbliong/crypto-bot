import json
from datetime import datetime, timezone, timedelta

WIB = timezone(timedelta(hours=7))
START_TODAY_MS = int(datetime(2026, 11, 21, 0, 0, 0, tzinfo=WIB).timestamp() * 1000)

with open('data/dryrun-3scenarios-live.json') as f:
    sc = json.load(f)

whale_keys = [
    'ap_golden_rules_30', 'ap_golden_rules_30_g',
    'ap_flash_runner_18', 'ap_flash_runner_18_g',
    'ap_pattern15s_30', 'ap_pattern15s_30_g',
    'ap_lategen_30', 'ap_lategen_30_g',
    'ap_lategen_moon_100', 'ap_lategen_moon_100_g',
    'ap_trifecta_lategen_30', 'ap_trifecta_lategen_30_g',
    'ap_trifecta_allgen_30', 'ap_trifecta_allgen_30_g',
    'ap_golden', 'ap_golden_8'
]

print("=== TRADES MASUK HARI INI (21 NOV 2026) PADA SKENARIO WHALE ===")
today_trades_by_scenario = {}
all_today_tokens = set()

for k in whale_keys:
    if k not in sc: continue
    s = sc[k]
    trades = s.get('closedTrades', [])
    today_t = [t for t in trades if t.get('openedAt', 0) >= START_TODAY_MS]
    if today_t:
        today_trades_by_scenario[k] = today_t
        for t in today_t:
            all_today_tokens.add(t.get('symbol'))

for k, trades in today_trades_by_scenario.items():
    wins = sum(1 for t in trades if t.get('isWin'))
    losses = len(trades) - wins
    pnl = sum(t.get('realizedPnlUsd', 0.0) for t in trades)
    print(f"\n📌 {k} ({sc[k].get('name')[:40]}):")
    print(f"   Total Trades Hari Ini: {len(trades)} | W/L: {wins}/{losses} | PnL: ${pnl:+.2f}")
    for t in trades:
        t_open = datetime.fromtimestamp(t['openedAt']/1000, WIB).strftime('%H:%M:%S')
        t_close = datetime.fromtimestamp(t['closedAt']/1000, WIB).strftime('%H:%M:%S')
        print(f"   - {t.get('symbol'):<8} | In: {t_open} -> Out: {t_close} | ROI: {t.get('roiPct', 0):>+6.1f}% | PnL: ${t.get('realizedPnlUsd', 0):>+6.2f} | Reason: {t.get('exitReason')}")

print("\n" + "=" * 70)
print(f"Total Token Unik Ditradingkan Whale Scenarios Hari Ini: {len(all_today_tokens)} ({', '.join(sorted(all_today_tokens))})")
