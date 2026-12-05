import json
from datetime import datetime, timezone, timedelta

WIB = timezone(timedelta(hours=7))
t0 = 1795280400000 # 2026-11-22 00:00:00 WIB
t0_str = datetime.fromtimestamp(t0/1000, WIB).strftime('%Y-%m-%d %H:%M:%S WIB')
now_str = datetime.now(WIB).strftime('%Y-%m-%d %H:%M:%S WIB')

with open('data/dryrun-3scenarios-live.json') as f:
    live = json.load(f)

scenarios_summary = []

for k, s in live.items():
    if not k.startswith('ap_'): continue
    trades = [t for t in s.get('closedTrades', []) if t.get('openedAt', 0) >= t0 or t.get('closedAt', 0) >= t0]
    if not trades: continue
    
    wins = [t for t in trades if t.get('isWin') or t.get('roiPct', 0) > 0]
    losses = [t for t in trades if not (t.get('isWin') or t.get('roiPct', 0) > 0)]
    wr = (len(wins) / len(trades) * 100) if trades else 0.0
    pnl = sum(t.get('realizedPnlUsd', 0.0) for t in trades)
    avg_roi = (sum(t.get('roiPct', 0.0) for t in trades) / len(trades)) if trades else 0.0
    
    scenarios_summary.append({
        'key': k,
        'label': s.get('name') or k,
        'trades': trades,
        'total_trades': len(trades),
        'wins': len(wins),
        'losses': len(losses),
        'wr': wr,
        'pnl': pnl,
        'avg_roi': avg_roi
    })

# Sort by PnL descending
scenarios_summary.sort(key=lambda x: x['pnl'], reverse=True)

print(f"==========================================================================================")
print(f"📊 LAPORAN PROFIT SKENARIO: DARI JAM 00:00 WIB (SEMALAM) S/D SEKARANG ({now_str})")
print(f"==========================================================================================")

profitable = [s for s in scenarios_summary if s['pnl'] > 0]
breakeven = [s for s in scenarios_summary if s['pnl'] == 0]
losing = [s for s in scenarios_summary if s['pnl'] < 0]

print(f"\n🟢 DAFTAR SKENARIO YANG SUDAH UNTUNG (PROFIT POSITIF):")
print(f"{'Skenario':<30} | {'Trades':<8} | {'W / L':<7} | {'Win Rate':<8} | {'Profit ($)':<12} | {'Avg ROI':<8}")
print("-" * 80)
for s in profitable:
    print(f"{s['key']:<30} | {s['total_trades']:<8} | {s['wins']}/{s['losses']:<5} | {s['wr']:5.1f}%   | ${s['pnl']:+9.2f}  | {s['avg_roi']:+6.2f}%")

print(f"\n🔍 DETAIL TRANSAKSI SKENARIO YANG UNTUNG:")
for s in profitable:
    print(f"\n👑 {s['key']} (Total Profit: ${s['pnl']:+.2f} USD | Win Rate: {s['wr']:.1f}%):")
    for t in s['trades']:
        sym = t.get('tokenSymbol') or t.get('symbol')
        roi = t.get('roiPct', 0.0)
        pnl = t.get('realizedPnlUsd', 0.0)
        opened = datetime.fromtimestamp(t['openedAt']/1000, WIB).strftime('%H:%M:%S')
        closed = datetime.fromtimestamp(t.get('closedAt', t['openedAt'])/1000, WIB).strftime('%H:%M:%S')
        dur = (t.get('closedAt', t['openedAt']) - t['openedAt']) / 1000
        reason = t.get('reason') or t.get('exitReason') or t.get('closeReason') or ''
        print(f"   [{opened}-{closed}] ({dur:4.1f}s) {sym:<10} | ROI: {roi:+6.2f}% | PnL: ${pnl:+6.2f} | Reason: {reason}")

if losing:
    print(f"\n🔴 SKENARIO YANG BELUM UNTUNG / MERUGI (UNTUK KOMPARASI):")
    print(f"{'Skenario':<30} | {'Trades':<8} | {'W / L':<7} | {'Win Rate':<8} | {'Profit ($)':<12} | {'Avg ROI':<8}")
    print("-" * 80)
    for s in losing:
        print(f"{s['key']:<30} | {s['total_trades']:<8} | {s['wins']}/{s['losses']:<5} | {s['wr']:5.1f}%   | ${s['pnl']:+9.2f}  | {s['avg_roi']:+6.2f}%")

