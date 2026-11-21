import json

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

print(f"{'Scenario Whale':<26} | {'Trades':<6} | {'W/L':<6} | {'WinRate':<7} | {'Net PnL ($)':<12} | {'Open'}")
print('-' * 72)
total_pnl = 0.0
for k in whale_keys:
    if k in sc:
        s = sc[k]
        trades = s.get('totalTrades', 0)
        w = s.get('wins', 0)
        l = s.get('losses', 0)
        wr = s.get('winRate', 0.0)
        pnl = s.get('realizedPnl', 0.0)
        op = len(s.get('openPositions', []))
        total_pnl += pnl
        print(f"{k:<26} | {trades:<6} | {w}/{l:<4} | {wr:>6.1f}% | ${pnl:>10.2f} | {op}")

print('-' * 72)
print(f"{'TOTAL PROFIT WHALE SCENARIOS':<26} | {'':<6} | {'':<6} | {'':<7} | ${total_pnl:>10.2f}")
