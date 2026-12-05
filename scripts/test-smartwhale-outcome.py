import json

events = []
with open('data/smartmoney-native-events.jsonl') as f:
    for line in f:
        line = line.strip()
        if not line: continue
        try:
            events.append(json.loads(line))
        except:
            pass

WINDOW_MS = 180 * 1000
buys_by_mint = {}
sells_by_mint = {}
convergences = []
cooldown = {}

for i, ev in enumerate(events):
    side = ev.get('side', 'buy')
    mint = ev.get('mint')
    ts = ev.get('timestamp', 0)
    usd = ev.get('amountUsd', 0)
    
    if side == 'sell':
        sells_by_mint.setdefault(mint, []).append(ev)
        continue
    
    if usd < 40:
        continue
        
    if cooldown.get(mint, 0) > ts:
        continue

    cutoff = ts - WINDOW_MS
    buys = buys_by_mint.get(mint, [])
    buys = [b for b in buys if b.get('timestamp', 0) >= cutoff]
    buys.append(ev)
    buys_by_mint[mint] = buys
    
    recent_sells = [s for s in sells_by_mint.get(mint, []) if s.get('timestamp', 0) >= cutoff]
    if recent_sells:
        continue
        
    makers = set(b.get('maker') for b in buys)
    tot_usd = sum(b.get('amountUsd', 0) for b in buys)
    
    if len(makers) >= 3 and tot_usd >= 500:
        # Check future events of this mint up to 120s
        entry_price = ev.get('priceUsd', 0)
        future_events = [e for e in events[i+1:] if e.get('mint') == mint and e.get('timestamp', 0) <= ts + 120 * 1000]
        max_price = entry_price
        min_price = entry_price
        has_sell_dump = False
        sell_dump_sec = None
        
        for fe in future_events:
            p = fe.get('priceUsd', 0)
            if p > max_price: max_price = p
            if p < min_price: min_price = p
            if fe.get('side') == 'sell' and fe.get('amountUsd', 0) >= 50:
                has_sell_dump = True
                if sell_dump_sec is None:
                    sell_dump_sec = (fe.get('timestamp', 0) - ts) / 1000

        max_gain = ((max_price - entry_price) / entry_price * 100) if entry_price > 0 else 0
        min_gain = ((min_price - entry_price) / entry_price * 100) if entry_price > 0 else 0

        convergences.append({
            'symbol': ev.get('symbol'),
            'mint': mint,
            'makers': len(makers),
            'tot_usd': tot_usd,
            'entry_price': entry_price,
            'max_gain': max_gain,
            'min_gain': min_gain,
            'has_sell_dump': has_sell_dump,
            'sell_dump_sec': sell_dump_sec
        })
        cooldown[mint] = ts + 600 * 1000

print(f"Total Smart Whale Convergences analyzed: {len(convergences)}")
wins = [c for c in convergences if c['max_gain'] >= 15.0]
big_wins = [c for c in convergences if c['max_gain'] >= 30.0]
losses = [c for c in convergences if c['max_gain'] < 10.0 and c['min_gain'] <= -10.0]
print(f"Tokens reaching >= +15% gain within 120s: {len(wins)} ({len(wins)/len(convergences)*100:.1f}%)")
print(f"Tokens reaching >= +30% gain within 120s: {len(big_wins)} ({len(big_wins)/len(convergences)*100:.1f}%)")
print(f"Tokens dropping <= -10% without reaching +10%: {len(losses)} ({len(losses)/len(convergences)*100:.1f}%)")

print("\nSample Convergences:")
for c in convergences[:10]:
    sell_str = f"Sell dump @ {c['sell_dump_sec']:.1f}s" if c['has_sell_dump'] else "No early sell"
    print(f"  {c['symbol']:<10} | Total: ${c['tot_usd']:6.1f} | Max: {c['max_gain']:+6.1f}% | Min: {c['min_gain']:+6.1f}% | {sell_str}")

