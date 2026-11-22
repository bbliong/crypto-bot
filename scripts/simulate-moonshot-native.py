import json
import collections

# Load cache
cache = json.load(open('data/smartmoney-tokens-cdp-cache.json'))

# Load events
events = []
with open('data/smartmoney-native-events.jsonl') as f:
    for line in f:
        line = line.strip()
        if not line: continue
        try:
            ev = json.loads(line)
            events.append(ev)
        except:
            pass

events.sort(key=lambda x: x.get('timestamp') or 0)
print(f"Total events loaded: {len(events)}")

# Group events by mint
events_by_mint = collections.defaultdict(list)
for ev in events:
    m = ev.get('tokenAddress') or ev.get('address') or ev.get('mint')
    if m:
        events_by_mint[m].append(ev)

def simulate_strategy(
    name,
    min_makers=3,
    min_usd=500.0,
    cadence_window_ms=60000,
    require_clean_dev=True,
    require_creator_close=True,
    min_holders=80,
    max_holders=5000,
    min_bluechip=0,
    max_entrapment=0.15,
    max_top10=30.0,
    tp_pct=18.0,
    sl_pct=-10.0,
    canary_exit_usd=40.0,
    max_hold_seconds=30
):
    trades = []
    
    for mint, m_events in events_by_mint.items():
        cdp = cache.get(mint, {})
        dev = cdp.get('dev') or {}
        trader = cdp.get('trader') or {}
        stat = cdp.get('stat') or {}
        
        # Profile checks
        if require_clean_dev:
            if len(dev.get('twitter_name_change_history') or []) > 0 or dev.get('twitter_rename_count', 0) > 0:
                continue
        if require_creator_close:
            if dev.get('creator_token_status') != 'creator_close':
                continue
        
        holders = int(stat.get('holder_count') or 0)
        if holders > 0 and (holders < min_holders or holders > max_holders):
            continue
            
        bluechips = int(trader.get('bluechip_owner_count') or 0)
        if bluechips < min_bluechip:
            continue
            
        entrapment = float(stat.get('top_entrapment_trader_percentage') or 0)
        if entrapment > max_entrapment:
            continue
            
        top10 = float(stat.get('top_10_holder_rate') or 0) * 100.0
        if top10 > max_top10:
            continue
            
        # Detect convergence
        rolling_buys = []
        entry_idx = -1
        entry_price = 0.0
        entry_time = 0
        
        for idx, ev in enumerate(m_events):
            side = ev.get('side') or ev.get('event_type')
            ts = ev.get('timestamp') or 0
            amt = float(ev.get('amountUsd') or ev.get('amount_usd') or 0)
            maker = ev.get('maker')
            price = float(ev.get('priceUsd') or ev.get('price_usd') or 0)
            
            if side == 'buy' and price > 0:
                rolling_buys.append((ts, maker, amt, price))
                rolling_buys = [b for b in rolling_buys if (ts - b[0]) <= cadence_window_ms]
                
                unique_makers = set(b[1] for b in rolling_buys if b[1])
                total_vol = sum(b[2] for b in rolling_buys)
                
                if len(unique_makers) >= min_makers and total_vol >= min_usd:
                    entry_idx = idx
                    entry_price = price
                    entry_time = ts
                    break
                    
        if entry_idx == -1 or entry_price <= 0:
            continue
            
        # Simulate trade lifecycle
        entry_size_usd = 5.0
        exit_price = entry_price
        exit_reason = f"MAX_TIMEOUT_{max_hold_seconds}S"
        exit_time = entry_time
        
        for ev in m_events[entry_idx + 1:]:
            ts = ev.get('timestamp') or 0
            price = float(ev.get('priceUsd') or ev.get('price_usd') or 0)
            side = ev.get('side') or ev.get('event_type')
            amt = float(ev.get('amountUsd') or ev.get('amount_usd') or 0)
            
            elapsed_sec = (ts - entry_time) / 1000.0
            if elapsed_sec > max_hold_seconds:
                exit_reason = f"MAX_TIMEOUT_{max_hold_seconds}S"
                exit_price = price if price > 0 else exit_price
                exit_time = ts
                break
                
            if price > 0:
                current_roi = ((price - entry_price) / entry_price) * 100.0
                
                # Check TP
                if current_roi >= tp_pct:
                    exit_reason = f"TAKE_PROFIT_+{tp_pct}%"
                    exit_price = price
                    exit_time = ts
                    break
                    
                # Check SL
                if current_roi <= sl_pct:
                    exit_reason = f"STOP_LOSS_{sl_pct}%"
                    exit_price = price
                    exit_time = ts
                    break
                    
            # Check Canary Sell
            if side == 'sell' and amt >= canary_exit_usd:
                exit_reason = f"CANARY_SELL_${amt:.0f}"
                exit_price = price if price > 0 else exit_price
                exit_time = ts
                break
                
        # Calculate PnL
        raw_roi = ((exit_price - entry_price) / entry_price) * 100.0 if entry_price > 0 else 0.0
        net_roi = raw_roi - 0.5 # 0.5% roundtrip fee
        pnl_usd = (net_roi / 100.0) * entry_size_usd
        
        trades.append({
            'mint': mint,
            'symbol': m_events[0].get('tokenSymbol') or m_events[0].get('symbol'),
            'entry_price': entry_price,
            'exit_price': exit_price,
            'roi_pct': net_roi,
            'pnl_usd': pnl_usd,
            'reason': exit_reason,
            'hold_s': (exit_time - entry_time) / 1000.0
        })

    n = len(trades)
    wins = [t for t in trades if t['roi_pct'] > 0]
    losses = [t for t in trades if t['roi_pct'] <= 0]
    rugs = [t for t in trades if t['roi_pct'] <= -50.0]
    tot_pnl = sum(t['pnl_usd'] for t in trades)
    wr = (len(wins) / n * 100) if n else 0.0
    avg_roi = (sum(t['roi_pct'] for t in trades) / n) if n else 0.0
    
    print(f"\n{'='*75}")
    print(f"📌 {name.upper()}")
    print(f"{'='*75}")
    print(f"  Total Trades   : {n}")
    print(f"  Win / Loss     : {len(wins)} Menang / {len(losses)} Kalah")
    print(f"  Win Rate       : {wr:5.1f}%")
    print(f"  Rugpulls (<-50%): {len(rugs)}")
    print(f"  Total Net PnL  : ${tot_pnl:+7.2f} USD")
    print(f"  Avg ROI        : {avg_roi:+6.2f}%")
    
    if n > 0:
        print(f"  Sampel Trades:")
        for t in trades[:8]:
            print(f"    {t['symbol']:<10} | ROI: {t['roi_pct']:+6.1f}% | PnL: ${t['pnl_usd']:+5.2f} | Reason: {t['reason']}")
            
    return {
        'name': name,
        'trades': n,
        'wins': len(wins),
        'losses': len(losses),
        'wr': wr,
        'rugs': len(rugs),
        'pnl': tot_pnl,
        'avg_roi': avg_roi
    }

# 1. Baseline Scalp: Tanpa filter apa pun (Makers 3, $500, TP 18%, SL -10%, Timeout 30s)
simulate_strategy(
    "1. Baseline Scalp (Tanpa Filter Dev/Bluechip)",
    min_makers=3, min_usd=500.0,
    require_clean_dev=False, require_creator_close=False,
    min_holders=0, max_holders=999999, min_bluechip=0,
    max_entrapment=1.0, max_top10=100.0,
    tp_pct=18.0, sl_pct=-10.0, canary_exit_usd=40.0, max_hold_seconds=30
)

# 2. Smart Whale + Clean CTO (Clean Dev + Creator Close + Holders 80-5000 + Entrapment < 15%)
simulate_strategy(
    "2. Smart Whale + Clean CTO + Anti-Scam Shield",
    min_makers=3, min_usd=500.0,
    require_clean_dev=True, require_creator_close=True,
    min_holders=80, max_holders=5000, min_bluechip=0,
    max_entrapment=0.15, max_top10=30.0,
    tp_pct=18.0, sl_pct=-10.0, canary_exit_usd=40.0, max_hold_seconds=30
)

# 3. Moonshot Scalp Mode: Clean CTO + Bluechip >= 5
simulate_strategy(
    "3. Moonshot Scalp (Bluechip >= 5 + TP 18% / SL -10%)",
    min_makers=3, min_usd=500.0,
    require_clean_dev=True, require_creator_close=True,
    min_holders=80, max_holders=5000, min_bluechip=5,
    max_entrapment=0.15, max_top10=30.0,
    tp_pct=18.0, sl_pct=-10.0, canary_exit_usd=40.0, max_hold_seconds=30
)

# 4. Moonshot Runner Mode: Clean CTO + Bluechip >= 5 + Extended Hold (TP 35% / SL -12% / Timeout 120s)
simulate_strategy(
    "4. Moonshot Runner (Bluechip >= 5 + TP +35% / SL -12% / 120s)",
    min_makers=3, min_usd=500.0,
    require_clean_dev=True, require_creator_close=True,
    min_holders=80, max_holders=5000, min_bluechip=5,
    max_entrapment=0.15, max_top10=30.0,
    tp_pct=35.0, sl_pct=-12.0, canary_exit_usd=50.0, max_hold_seconds=120
)

# 5. Super Consensus Runner: Makers >= 5, Volume >= $800, TP +35%, SL -12%, Timeout 120s
simulate_strategy(
    "5. Super Consensus Runner (Makers >= 5, Vol >= $800, TP +35%, 120s)",
    min_makers=5, min_usd=800.0,
    require_clean_dev=True, require_creator_close=True,
    min_holders=80, max_holders=5000, min_bluechip=0,
    max_entrapment=0.15, max_top10=30.0,
    tp_pct=35.0, sl_pct=-12.0, canary_exit_usd=50.0, max_hold_seconds=120
)
