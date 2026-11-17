#!/usr/bin/env python3
import json
import subprocess
import sys

def run_gen5_backtest():
    print("Loading GMGN raw items from journalctl (since 2026-11-08)...")
    cmd = ['journalctl', '--user-unit=crypto-bot-wallet-follower.service', '--since=2026-11-08 00:00:00', '--grep=GMGN WS RAW ITEM', '--no-pager']
    res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

    events = []
    for line in res.stdout.split('\n'):
        if 'Raw: ' in line:
            try:
                raw_json = line[line.index('Raw: ') + 5:].strip()
                data = json.loads(raw_json)
                events.append(data)
            except:
                pass

    tokens = {}
    for e in events:
        mint = e.get('a')
        if not mint: continue
        if mint not in tokens: tokens[mint] = []
        tokens[mint].append(e)

    # Filter high-conviction pools
    high_conviction = {}
    for mint, evs in tokens.items():
        evs.sort(key=lambda x: x.get('t', 0))
        first_buy = next((e for e in evs if e.get('e') == 'buy'), None)
        if first_buy and (float(first_buy.get('qa') or 0) >= 20 or float(first_buy.get('au') or 0) >= 1800):
            sym = first_buy.get('bs') or first_buy.get('bn') or mint[:8]
            high_conviction[mint] = {
                'mint': mint,
                'symbol': sym,
                'first_time': first_buy.get('t', 0),
                'first_buy': first_buy,
                'duration': evs[-1].get('t', 0) - first_buy.get('t', 0),
                'trades': len(evs),
                'events': evs
            }

    symbol_groups = {}
    for mint, info in high_conviction.items():
        sym = info['symbol']
        if sym not in symbol_groups:
            symbol_groups[sym] = []
        symbol_groups[sym].append(info)

    gen5_list = []
    for sym, mint_list in symbol_groups.items():
        if len(mint_list) >= 5:
            mint_list.sort(key=lambda x: x['first_time'])
            g5 = mint_list[4] # index 4 is Gen 5
            g4 = mint_list[3] # index 3 is Gen 4
            gen5_list.append({
                'symbol': sym,
                'total_gen': len(mint_list),
                'g5': g5,
                'g4': g4
            })

    print(f"\nLoaded {len(gen5_list)} tokens with Gen 5.\n")

    stake = 20.0
    fee_pct = 1.0
    results = []

    for item in gen5_list:
        sym = item['symbol']
        g5 = item['g5']
        g4 = item['g4']
        mint = g5['mint']
        evs = g5['events']
        
        first_buy = g5['first_buy']
        t0 = first_buy.get('t', 0)
        whale_p = float(first_buy.get('pu') or 0)
        
        dur_total = g5['duration']
        trades_total = g5['trades']
        
        # Rule check:
        # Grace Window (Detik 20-25 confirmation):
        # 1. Alive at second 25 (dur >= 25s)
        # 2. txCount >= 15
        if dur_total < 25:
            results.append({
                'sym': sym, 'mint': mint, 'dur': dur_total, 'trades': trades_total,
                'outcome': 'FILTERED', 'reason': f'Mati di detik {dur_total}s (<25s)',
                'pnl': 0.0, 'status': '❌ DIBLOKIR: Rug kilat'
            })
            continue
        if trades_total < 15:
            results.append({
                'sym': sym, 'mint': mint, 'dur': dur_total, 'trades': trades_total,
                'outcome': 'FILTERED', 'reason': f'Sepi transaksi ({trades_total} trades < 15)',
                'pnl': 0.0, 'status': '❌ DIBLOKIR: Kurang traksi'
            })
            continue
            
        evs_25 = [e for e in evs if (e.get('t', 0) - t0) <= 25 and float(e.get('pu') or 0) > 0]
        entry_ev = evs_25[-1] if evs_25 else first_buy
        entry_p = float(entry_ev.get('pu') or whale_p)
        if entry_p <= 0: entry_p = whale_p
        
        post_evs = [e for e in evs if (e.get('t', 0) - t0) > 25 and float(e.get('pu') or 0) > 0]
        
        hit_tp = False
        hit_sl = False
        hit_time = 0
        max_gain = -999.0
        min_gain = 999.0
        
        for e in post_evs:
            p = float(e.get('pu') or 0)
            gain = (p - entry_p) / entry_p * 100.0
            sec = e.get('t', 0) - t0
            
            if gain > max_gain: max_gain = gain
            if gain < min_gain: min_gain = gain
            
            if gain >= 30.0 and not hit_tp and not hit_sl:
                hit_tp = True
                hit_time = sec
                break
            elif gain <= -15.0 and not hit_tp and not hit_sl:
                hit_sl = True
                hit_time = sec
                break
                
        if hit_tp:
            pnl = stake * ((30.0 - fee_pct) / 100.0)
            outcome = 'WIN'
            status = f'🟢 WIN TP +30% @ {hit_time}s'
        elif hit_sl:
            pnl = stake * ((-15.0 - fee_pct) / 100.0)
            outcome = 'LOSS'
            status = f'🔴 LOSS SL -15% @ {hit_time}s'
        else:
            net_pct = max_gain - fee_pct
            pnl = stake * (net_pct / 100.0)
            outcome = 'WIN' if net_pct > 0 else 'LOSS'
            status = f'🟡 TIMEOUT ({max_gain:+.1f}%)'
            
        results.append({
            'sym': sym, 'mint': mint, 'dur': dur_total, 'trades': trades_total,
            'entry_p': entry_p, 'max_gain': max_gain, 'min_gain': min_gain,
            'status': status, 'outcome': outcome, 'pnl': pnl, 'g4_dur': g4['duration']
        })

    print("="*105)
    print(f"{'Symbol':<10} | {'Mint':<10} | {'Durasi':<8} | {'Trades':<7} | {'Entry Price':<14} | {'Peak Gain':<10} | {'Status':<23} | {'PnL ($)'}")
    print("-"*105)
    for r in results:
        if r['outcome'] == 'FILTERED':
            print(f"{r['sym']:<10} | {r['mint'][:8]}... | {r['dur']:4d}s   | {r['trades']:5d} | {'-':<14} | {'-':<10} | {r['status']:<23} | $ 0.00")
        else:
            print(f"{r['sym']:<10} | {r['mint'][:8]}... | {r['dur']:4d}s   | {r['trades']:5d} | ${r['entry_p']:.8f} | {r['max_gain']:+6.1f}%    | {r['status']:<23} | ${r['pnl']:+6.2f}")

    traded = [r for r in results if r['outcome'] in ('WIN', 'LOSS')]
    wins = sum(1 for r in traded if r['outcome'] == 'WIN')
    losses = sum(1 for r in traded if r['outcome'] == 'LOSS')
    tot_pnl = sum(r['pnl'] for r in traded)
    print("="*105)
    print(f"TOTAL TRADE: {len(traded)} | MENANG: {wins} | KALAH: {losses} | WIN RATE: {wins/len(traded)*100:.1f}% | TOTAL PNL: ${tot_pnl:+.2f}")

if __name__ == '__main__':
    run_gen5_backtest()
