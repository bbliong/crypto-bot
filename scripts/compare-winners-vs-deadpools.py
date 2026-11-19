import subprocess, json
from datetime import datetime

# 1. Extract data from journalctl for Nov 18 & 19
cmd = ['journalctl', '--user-unit=crypto-bot-wallet-follower.service', '--since=2026-11-18 00:00:00', '--until=2026-11-19 23:59:59', '--grep=GMGN WS RAW ITEM', '--no-pager']
res = subprocess.run(cmd, stdout=subprocess.PIPE, text=True, errors='ignore')

events = []
for line in res.stdout.split('\n'):
    if 'Raw: ' in line:
        try:
            events.append(json.loads(line[line.index('Raw: ') + 5:].strip()))
        except:
            pass

dead_mints = [
  'CZSpB57ucvkU61JPsx4WiJ1PXhvcsEGkPkVC5SexAPA8', # GTAVI 02:21
  '9ZUqDXh6GCfWgWGawE9w72kUns3Y1k9XdYf3XEDjPQME', # GTAVI 02:31
  'ADURRwWVeibAcj8YcaFy6gxatFFx2UJpccaEnQ6YJk43', # DacityCoin 02:51
  'GNbCGxMvJYFRkJSVgRgGeF9Xzo8GEEovdXbsiXWVKemY', # PS5 04:05
  '83x5XgbEZaPPe8KQ13TV2ca2PW4Hyi1GwzX4bi4ygz57', # NVIDIANS 07:41
  'GtVUBcQAxrB39vim7rp1TMtdDKxbeQ9eSufuCtNf4Vx3', # NVIDIANS 08:08
  'e2hcCiFi6tHcE3AnvxwRqW753JcEoqPkgztKZsFvCee', # GTAVI 10:14
  '9QotfRX8ttmgbMggF4kCynSH4LSP4tx7APRYqqTrN7RR', # IDRENT 17:47
  'DdCLKX4mDz1gbuaxWtKxNrGKtEJEeGHxxiyjM93D3UWG'  # IDRENT 17:52
]

# Winners from Nov 18: GTAVI (02:19), PS5 (04:18), Jensen (06:34), NVIDIANS (07:31), Spud (08:38), AI (10:40), FAILE (16:13)
# Winners from Nov 19: BUNC G5 (10:37), FNDR G4 (11:51), After G1 (12:03), After G2 (12:17)
winner_times = ['02:19:02', '04:18:01', '06:34:05', '07:31:24', '08:38:54', '10:40:30', '16:13:46']

tokens = {}
for e in events:
    mint = e.get('a')
    if not mint: continue
    tokens.setdefault(mint, []).append(e)

print(f"Total tokens found in events: {len(tokens)}")

dead_data = []
winner_data = []

for mint, evs in tokens.items():
    evs.sort(key=lambda x: x.get('t', 0))
    first_buy = next((e for e in evs if e.get('e') == 'buy'), None)
    if not first_buy: continue
    t0 = first_buy.get('t', 0)
    t_str = datetime.fromtimestamp(t0).strftime('%H:%M:%S')
    sym = first_buy.get('bs')
    
    # 0 to 20s transactions
    evs_20s = [e for e in evs if 0 <= (e.get('t', 0) - t0) <= 20]
    buys_20s = [e for e in evs_20s if e.get('e') == 'buy']
    sells_20s = [e for e in evs_20s if e.get('e') == 'sell']
    
    # Post 20s transactions
    evs_post_20s = [e for e in evs if (e.get('t', 0) - t0) > 20]
    buys_post_20s = [e for e in evs_post_20s if e.get('e') == 'buy']
    
    # Max price overall
    p0 = float(first_buy.get('pu') or 0)
    prices = [float(e.get('pu') or 0) for e in evs if float(e.get('pu') or 0) > 0]
    p_max = max(prices) if prices else p0
    gain_max = ((p_max - p0) / p0) * 100 if p0 > 0 else 0
    
    total_duration = evs[-1].get('t', 0) - t0
    
    info = {
        'sym': sym,
        'time': t_str,
        'mint': mint,
        'first_sol': float(first_buy.get('qa') or 0),
        'total_events': len(evs),
        'events_0_20s': len(evs_20s),
        'buys_0_20s': len(buys_20s),
        'events_after_20s': len(evs_post_20s),
        'buys_after_20s': len(buys_post_20s),
        'duration_sec': total_duration,
        'max_gain': gain_max
    }
    
    if mint in dead_mints:
        dead_data.append(info)
    elif t_str in winner_times:
        winner_data.append(info)

print("="*120)
print(f"🔬 PERBANDINGAN FORENSIK: 7 TOKEN PEMENANG VS 9 TOKEN RUGPULL/DEAD POOL")
print("="*120)

print("\n🟢 GOLONGAN TOKEN PEMENANG (WINNERS +30% TP):")
print(f"{'Simbol':<12} | {'Jam':<8} | {'1st Buy':<8} | {'Tx (0-20s)':<12} | {'Tx (>20s)':<12} | {'Buys (>20s)':<12} | {'Durasi Hidup':<14} | {'Max ATH Gain'}")
print("-" * 120)
for w in winner_data:
    print(f"{w['sym']:<12} | {w['time']:<8} | {w['first_sol']:>5.1f} SOL | {w['events_0_20s']:>10} tx | {w['events_after_20s']:>10} tx | {w['buys_after_20s']:>10} buys | {w['duration_sec']:>11} detik | {w['max_gain']:>+10.1f}%")

print("\n🚨 GOLONGAN TOKEN MATI / RUGPULL (DEAD POOLS):")
print(f"{'Simbol':<12} | {'Jam':<8} | {'1st Buy':<8} | {'Tx (0-20s)':<12} | {'Tx (>20s)':<12} | {'Buys (>20s)':<12} | {'Durasi Hidup':<14} | {'Max ATH Gain'}")
print("-" * 120)
for d in dead_data:
    print(f"{d['sym']:<12} | {d['time']:<8} | {d['first_sol']:>5.1f} SOL | {d['events_0_20s']:>10} tx | {d['events_after_20s']:>10} tx | {d['buys_after_20s']:>10} buys | {d['duration_sec']:>11} detik | {d['max_gain']:>+10.1f}%")

print("="*120)
