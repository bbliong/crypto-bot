import json

with open('data/smartmoney-tokens-cdp-cache.json') as f:
    cache = json.load(f)

# Load events
events = []
with open('data/smartmoney-native-events.jsonl') as f:
    for line in f:
        line = line.strip()
        if not line: continue
        try: events.append(json.loads(line))
        except: pass

# Re-run simulation and inspect the 7 losing trades
def is_token_shielded(mint):
    prof = cache.get(mint, {})
    dev = prof.get('dev') or {}
    trader = prof.get('trader') or {}
    stat = prof.get('stat') or {}
    renames = len(dev.get('twitter_name_change_history') or [])
    if renames > 0: return False, "TWITTER_RENAMED"
    if stat.get('is_wash_trading') is True: return False, "WASH_TRADING"
    insiders = trader.get('insider_count', 0)
    if insiders >= 8: return False, "INSIDERS_HIGH"
    bundlers = trader.get('bundler_count', 0)
    if bundlers >= 300: return False, "BUNDLER_SWARM"
    top10 = float(dev.get('top_10_holder_rate') or 0)
    if top10 > 0.25: return False, "TOP10_HOARDING"
    dev_status = dev.get('creator_token_status')
    bluechips = trader.get('bluechip_owner_count', 0)
    if dev_status == 'creator_close' and bluechips < 1: return False, "DEV_CLOSE_NO_BLUECHIP"
    return True, "OK"

WINDOW_MS = 180 * 1000
buys_by_mint = {}
sells_by_mint = {}
cooldown = {}
sim_trades = []

for i, ev in enumerate(events):
    side = ev.get('side', 'buy')
    mint = ev.get('mint')
    ts = ev.get('timestamp', 0)
    usd = ev.get('amountUsd', 0)
    if side == 'sell':
        sells_by_mint.setdefault(mint, []).append(ev)
        continue
    if usd < 50: continue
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
    if len(makers) >= 3 and tot_usd >= 500:
        allowed, reason = is_token_shielded(mint)
        if not allowed: continue
        detect_price = ev.get('priceUsd', 0)
        cooldown[mint] = ts + 600 * 1000
        grace_cutoff = ts + 5000
        future_events = [e for e in events[i+1:] if e.get('mint') == mint]
        grace_events = [e for e in future_events if e.get('timestamp', 0) <= grace_cutoff]
        grace_sells = [e for e in grace_events if e.get('side') == 'sell' and e.get('amountUsd', 0) >= 40]
        if grace_sells: continue
        entry_price = detect_price
        for ge in grace_events:
            if ge.get('priceUsd', 0) > 0: entry_price = ge.get('priceUsd')
        surge = ((entry_price - detect_price) / detect_price * 100) if detect_price > 0 else 0
        if surge < 1.0 or surge > 35.0: continue
        
        exit_cutoff = grace_cutoff + 30 * 1000
        post_entry = [e for e in future_events if grace_cutoff < e.get('timestamp', 0) <= exit_cutoff]
        exit_price = entry_price
        exit_reason = 'TIMEOUT_30S'
        peak_price = entry_price
        trough_price = entry_price
        
        for pe in post_entry:
            p = pe.get('priceUsd', 0)
            if p <= 0: continue
            if p > peak_price: peak_price = p
            if p < trough_price: trough_price = p
            gain = (p - entry_price) / entry_price * 100
            if gain >= 18.0:
                exit_price = p
                exit_reason = 'NET_TP_18%'
                break
            if gain <= -10.0:
                exit_price = p
                exit_reason = 'SL_-10%'
                break
            if pe.get('side') == 'sell' and pe.get('amountUsd', 0) >= 40:
                exit_price = p
                exit_reason = f"CANARY_SELL_${pe.get('amountUsd', 0):.0f}"
                break
            exit_price = p
            
        roi = ((exit_price - entry_price) / entry_price * 100) if entry_price > 0 else 0
        max_possible_gain = ((peak_price - entry_price) / entry_price * 100) if entry_price > 0 else 0
        max_drawdown = ((trough_price - entry_price) / entry_price * 100) if entry_price > 0 else 0
        
        sim_trades.append({
            'symbol': ev.get('symbol'),
            'mint': mint,
            'roi': roi,
            'reason': exit_reason,
            'entry_price': entry_price,
            'exit_price': exit_price,
            'max_gain': max_possible_gain,
            'max_drawdown': max_drawdown,
            'post_events_count': len(post_entry),
            'surge': surge,
            'tot_usd': tot_usd,
            'makers': len(makers)
        })

print("==========================================================================================")
print("🔍 ANALISIS MENDALAM 7 LOSSES / BREAKEVEN")
print("==========================================================================================")
losses = [t for t in sim_trades if t['roi'] <= 0]
for idx, t in enumerate(losses):
    sym = t['symbol']
    mint = t['mint']
    prof = cache.get(mint, {})
    dev = prof.get('dev') or {}
    trader = prof.get('trader') or {}
    
    print(f"\n--- Loss #{idx+1}: {sym} [ROI: {t['roi']:+6.2f}% | Exit: {t['reason']}] ---")
    print(f"   Harga Masuk   : ${t['entry_price']:.8f} (Surge di Grace: +{t['surge']:.2f}%)")
    print(f"   Harga Keluar  : ${t['exit_price']:.8f}")
    print(f"   Peak Max Gain : {t['max_gain']:+6.2f}% | Max Drawdown: {t['max_drawdown']:+6.2f}%")
    print(f"   Aktivitas 30s : {t['post_events_count']} events terdeteksi setelah entry")
    print(f"   Makers Buy    : {t['makers']} dompet ($ {t['tot_usd']:.1f} USD)")
    print(f"   Profil GMGN   : Dev Status: {dev.get('creator_token_status')} | Bluechips: {trader.get('bluechip_owner_count')} | Insiders: {trader.get('insider_count')} | Bundlers: {trader.get('bundler_count')}")

