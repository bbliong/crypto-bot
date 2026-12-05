import json

with open('data/smartmoney-tokens-cdp-cache.json') as f:
    cache = json.load(f)

all_trades = []
seen_trades = set()

for path in [
    'data/backup-dryrun-before-escalation-reset-1795273538049.json',
    'data/backup-dryrun-before-smartwhale-reset-1795282864304.json',
    'data/dryrun-3scenarios-live.json'
]:
    with open(path) as f:
        d = json.load(f)
    for k in ['ap_smartmoney_convergence_30', 'ap_smartmoney_convergence_30_g']:
        for t in d.get(k, {}).get('closedTrades', []):
            trade_id = (t.get('mint'), t.get('openedAt'))
            if trade_id not in seen_trades:
                seen_trades.add(trade_id)
                all_trades.append(t)

def evaluate_portfolio(filter_fn, label):
    accepted = []
    rejected = []
    
    for t in all_trades:
        mint = t.get('mint')
        prof = cache.get(mint, {})
        allowed, reason = filter_fn(t, prof)
        if allowed:
            accepted.append(t)
        else:
            rejected.append((t, reason))
            
    n = len(accepted)
    wins = [t for t in accepted if t.get('isWin') or t.get('roiPct', 0) > 0]
    losses = [t for t in accepted if not (t.get('isWin') or t.get('roiPct', 0) > 0)]
    rugs = [t for t in accepted if t.get('roiPct', 0) <= -80.0]
    
    wr = (len(wins) / n * 100) if n else 0.0
    tot_pnl = sum(t.get('realizedPnlUsd', 0.0) for t in accepted)
    avg_roi = (sum(t.get('roiPct', 0.0) for t in accepted) / n) if n else 0.0
    rej_rugs = sum(1 for t, r in rejected if t.get('roiPct', 0) <= -80.0)
    
    print(f"\n==========================================================================================")
    print(f"📌 {label.upper()}")
    print(f"==========================================================================================")
    print(f"   Trades Lolos    : {n:3d} / {len(all_trades)} (Ditolak: {len(rejected)})")
    print(f"   Menang / Kalah  : {len(wins)} Menang / {len(losses)} Kalah")
    print(f"   Win Rate        : {wr:5.1f}%")
    print(f"   Rugpull Lolos   : {len(rugs):2d} (Berhasil Diblokir: {rej_rugs:2d} dari 42 Rugpull!)")
    print(f"   Total Net PnL   : ${tot_pnl:+7.2f} USD")
    print(f"   Rata-rata ROI   : {avg_roi:+6.2f}%")

def filter_v5(t, prof):
    dev = prof.get('dev') or {}
    trader = prof.get('trader') or {}
    stat = prof.get('stat') or {}
    
    # 1. Anti Serial Scammer (Twitter Rename)
    renames = len(dev.get('twitter_name_change_history') or [])
    if renames > 0: return False, "TWITTER_RENAMED"
        
    # 2. Anti-Wash Trading (GMGN Native)
    if stat.get('is_wash_trading') is True: return False, "WASH_TRADING"
        
    # 3. Anti-Extreme Insiders
    insiders = trader.get('insider_count', 0)
    if insiders >= 8: return False, "INSIDERS_HIGH"
        
    # 4. Anti-Bundler Swarm (Bundler count >= 300)
    bundlers = trader.get('bundler_count', 0)
    if bundlers >= 300: return False, "BUNDLER_SWARM"
    
    # 5. Top 10 Hoarding Cap (<= 25%)
    top10 = float(dev.get('top_10_holder_rate') or 0)
    if top10 > 0.25: return False, "TOP10_HOARDING"
    
    # 6. Dev Status & Bluechip Conviction
    dev_status = dev.get('creator_token_status')
    bluechips = trader.get('bluechip_owner_count', 0)
    if dev_status == 'creator_close' and bluechips < 1:
        return False, "DEV_CLOSE_NO_BLUECHIP"
        
    return True, "OK"

evaluate_portfolio(filter_v5, "5. GMGN Forensic Shield + Bundler Cap (<300) + Top10 Cap (<=25%)")
