import json, os

CACHE_FILE = 'data/smartmoney-tokens-cdp-cache.json'
if not os.path.exists(CACHE_FILE):
    print("Cache not found yet.")
    exit(0)

with open(CACHE_FILE) as f:
    cache = json.load(f)

# Load all 239 unique trades
all_trades = []
seen_trades = set()

for path in [
    'data/backup-dryrun-before-escalation-reset-1795273538049.json',
    'data/backup-dryrun-before-smartwhale-reset-1795282864304.json',
    'data/dryrun-3scenarios-live.json'
]:
    if not os.path.exists(path): continue
    with open(path) as f:
        d = json.load(f)
    for k in ['ap_smartmoney_convergence_30', 'ap_smartmoney_convergence_30_g']:
        for t in d.get(k, {}).get('closedTrades', []):
            trade_id = (t.get('mint'), t.get('openedAt'))
            if trade_id not in seen_trades:
                seen_trades.add(trade_id)
                all_trades.append(t)

print(f"Total trades to evaluate: {len(all_trades)}")
print(f"Total token profiles in cache: {len(cache)}")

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
    
    # Calculate rugpulls blocked
    rej_rugs = sum(1 for t, r in rejected if t.get('roiPct', 0) <= -80.0)
    
    print(f"\n==========================================================================================")
    print(f"📌 {label.upper()}")
    print(f"==========================================================================================")
    print(f"   Trades Lolos    : {n:3d} / {len(all_trades)} (Ditolak: {len(rejected)})")
    print(f"   Menang / Kalah  : {len(wins)} Menang / {len(losses)} Kalah")
    print(f"   Win Rate        : {wr:5.1f}%")
    print(f"   Rugpull Lolos   : {len(rugs):2d} (Berhasil Diblokir: {rej_rugs:2d} Rugpull!)")
    print(f"   Total Net PnL   : ${tot_pnl:+7.2f} USD")
    print(f"   Rata-rata ROI   : {avg_roi:+6.2f}%")
    return {
        'label': label,
        'trades': n,
        'wins': len(wins),
        'losses': len(losses),
        'wr': wr,
        'rugs': len(rugs),
        'rugs_blocked': rej_rugs,
        'pnl': tot_pnl,
        'avg_roi': avg_roi
    }

# Filter 1: Baseline (Semua Masuk)
def filter_baseline(t, prof):
    return True, "BASELINE_ALL"

# Filter 2: Anti-Serial Rename Dev
def filter_anti_rename(t, prof):
    dev = prof.get('dev') or {}
    renames = len(dev.get('twitter_name_change_history') or [])
    if renames > 0:
        return False, f"TWITTER_RENAMED_{renames}X"
    return True, "OK"

# Filter 3: Anti-Rename + Anti-Insiders & Entrapment
def filter_anti_rename_insiders(t, prof):
    dev = prof.get('dev') or {}
    renames = len(dev.get('twitter_name_change_history') or [])
    if renames > 0:
        return False, f"TWITTER_RENAMED_{renames}X"
    trader = prof.get('trader') or {}
    insiders = trader.get('insider_count', 0)
    if insiders >= 10:
        return False, f"INSIDERS_TOO_HIGH_{insiders}"
    return True, "OK"

# Filter 4: Forensic Shield Lengkap (Rename = 0, Insiders < 10, Dev Check, Bluechip Protection)
def filter_forensic_shield(t, prof):
    dev = prof.get('dev') or {}
    trader = prof.get('trader') or {}
    stat = prof.get('stat') or {}
    
    # 1. Anti Serial Scammer (Twitter Rename)
    renames = len(dev.get('twitter_name_change_history') or [])
    if renames > 0:
        return False, f"TWITTER_RENAMED_{renames}X"
        
    # 2. Anti-Wash Trading (GMGN Native)
    if stat.get('is_wash_trading') is True:
        return False, "GMGN_WASH_TRADING"
        
    # 3. Anti-Extreme Insiders
    insiders = trader.get('insider_count', 0)
    if insiders >= 8:
        return False, f"INSIDERS_{insiders}"
        
    # 4. Dev Status & Bluechip Conviction
    # Jika dev sudah creator_close, WAJIB didukung minimal 1 Bluechip Holder
    dev_status = dev.get('creator_token_status')
    bluechips = trader.get('bluechip_owner_count', 0)
    if dev_status == 'creator_close' and bluechips < 1:
        return False, "DEV_CLOSE_NO_BLUECHIP"
        
    return True, "OK"

# Execute Backtests
r1 = evaluate_portfolio(filter_baseline, "1. Baseline Asli (Tanpa Filter Tambahan)")
r2 = evaluate_portfolio(filter_anti_rename, "2. + Filter Anti-Serial Rename Dev (xcc == 0)")
r3 = evaluate_portfolio(filter_anti_rename_insiders, "3. + Filter Anti-Rename + Anti-Insiders (< 8)")
r4 = evaluate_portfolio(filter_forensic_shield, "4. GMGN Forensic Shield Lengkap (Rename 0 + Wash False + Insiders <8 + Bluechip)")

