import json

events = []
with open('data/smartmoney-native-events.jsonl') as f:
    for line in f:
        line = line.strip()
        if not line: continue
        try: events.append(json.loads(line))
        except: pass

WINDOW_MS = 180 * 1000

configs = [
    {"name": "3 Makers / $500 Tot / $50 Single", "min_m": 3, "min_tot": 500, "min_s": 50, "grace": 5.0},
    {"name": "2 Makers / $400 Tot / $100 Single", "min_m": 2, "min_tot": 400, "min_s": 100, "grace": 5.0},
    {"name": "2 Makers / $500 Tot / $100 Single", "min_m": 2, "min_tot": 500, "min_s": 100, "grace": 5.0},
    {"name": "3 Makers / $400 Tot / $50 Single", "min_m": 3, "min_tot": 400, "min_s": 50, "grace": 5.0},
    {"name": "3 Makers / $600 Tot / $75 Single", "min_m": 3, "min_tot": 600, "min_s": 75, "grace": 5.0},
]

for cfg in configs:
    min_m = cfg["min_m"]
    min_tot = cfg["min_tot"]
    min_s = cfg["min_s"]
    grace_sec = cfg["grace"]
    
    buys_by_mint = {}
    sells_by_mint = {}
    cooldown = {}
    trades = []

    for i, ev in enumerate(events):
        side = ev.get('side', 'buy')
        mint = ev.get('mint')
        ts = ev.get('timestamp', 0)
        usd = ev.get('amountUsd', 0)
        
        if side == 'sell':
            sells_by_mint.setdefault(mint, []).append(ev)
            continue
        
        if usd < min_s: continue
        if cooldown.get(mint, 0) > ts: continue

        cutoff = ts - WINDOW_MS
        buys = buys_by_mint.get(mint, [])
        buys = [b for b in buys if b.get('timestamp', 0) >= cutoff]
        buys.append(ev)
        buys_by_mint[mint] = buys
        
        recent_sells = [s for s in sells_by_mint.get(mint, []) if s.get('timestamp', 0) >= cutoff]
        if recent_sells: continue
            
        makers = set(b.get('maker') for b in buys)
        tot_usd = sum(b.get('amountUsd', 0) for b in buys)
        
        if len(makers) >= min_m and tot_usd >= min_tot:
            detect_price = ev.get('priceUsd', 0)
            cooldown[mint] = ts + 600 * 1000
            
            # Evaluate after grace_sec
            grace_cutoff = ts + int(grace_sec * 1000)
            future_events = [e for e in events[i+1:] if e.get('mint') == mint]
            grace_events = [e for e in future_events if e.get('timestamp', 0) <= grace_cutoff]
            
            grace_sells = [e for e in grace_events if e.get('side') == 'sell' and e.get('amountUsd', 0) >= 40]
            if grace_sells:
                continue
                
            entry_price = detect_price
            for ge in grace_events:
                if ge.get('priceUsd', 0) > 0:
                    entry_price = ge.get('priceUsd')
            
            surge = ((entry_price - detect_price) / detect_price * 100) if detect_price > 0 else 0
            if surge < 1.0 or surge > 35.0:
                continue
                
            exit_cutoff = grace_cutoff + 30 * 1000
            post_entry_events = [e for e in future_events if grace_cutoff < e.get('timestamp', 0) <= exit_cutoff]
            
            exit_price = entry_price
            exit_reason = 'TIMEOUT_30S'
            for pe in post_entry_events:
                p = pe.get('priceUsd', 0)
                if p <= 0: continue
                gain = (p - entry_price) / entry_price * 100
                if gain >= 15.0:
                    exit_price = p
                    exit_reason = 'TP_15%'
                    break
                if gain <= -10.0:
                    exit_price = p
                    exit_reason = 'SL_-10%'
                    break
                if pe.get('side') == 'sell' and pe.get('amountUsd', 0) >= 50:
                    exit_price = p
                    exit_reason = 'CANARY_SELL'
                    break
                exit_price = p

            roi = ((exit_price - entry_price) / entry_price * 100) if entry_price > 0 else 0
            trades.append({'roi': roi, 'reason': exit_reason, 'symbol': ev.get('symbol')})

    wins = [t for t in trades if t['roi'] > 0]
    wr = len(wins)/len(trades)*100 if trades else 0
    avg_roi = sum(t['roi'] for t in trades)/len(trades) if trades else 0
    tot_pnl = sum(t['roi'] * 5.0 / 100 for t in trades) # assume $5 stake
    print(f"{cfg['name']:<35} | Trades: {len(trades):2d} | W: {len(wins):2d} | WR: {wr:5.1f}% | Avg ROI: {avg_roi:+5.2f}% | PnL: ${tot_pnl:+.2f}")

