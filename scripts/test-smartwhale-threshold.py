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

print(f"Total raw smartmoney events: {len(events)}")

WINDOW_MS = 180 * 1000

for min_makers, min_tot in [(2, 100), (2, 300), (3, 300), (3, 500), (2, 500)]:
    buys_by_mint = {}
    sells_by_mint = {}
    convergences = []
    cooldown = {}

    for ev in events:
        side = ev.get('side', 'buy')
        mint = ev.get('mint')
        ts = ev.get('timestamp', 0)
        usd = ev.get('amountUsd', 0)
        maker = ev.get('maker')
        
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
        
        if len(makers) >= min_makers and tot_usd >= min_tot:
            convergences.append({
                'symbol': ev.get('symbol'),
                'mint': mint,
                'makers': len(makers),
                'tot_usd': tot_usd,
                'ts': ts
            })
            cooldown[mint] = ts + 600 * 1000

    print(f"Makers >= {min_makers}, Total USD >= ${min_tot}: {len(convergences)} convergences")
    if min_makers == 3 and min_tot == 500:
        for c in convergences[:8]:
            print(f"   Token: {c['symbol']:<10} | Makers: {c['makers']} | Total: ${c['tot_usd']:.1f}")

