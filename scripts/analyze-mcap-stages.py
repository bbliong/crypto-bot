import json, subprocess

cmd = "journalctl --user-unit=crypto-bot-wallet-follower.service --since=\"2026-11-08 00:00:00\" --grep=\"GMGN WS RAW ITEM\" --no-pager"
p = subprocess.Popen(cmd, shell=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

events = []
for line in p.stdout:
    if "Raw: " in line:
        try:
            raw_json = line[line.index("Raw: ") + 5:].strip()
            data = json.loads(raw_json)
            events.append(data)
        except:
            pass

tokens = {}
for e in events:
    mint = e.get("a")
    if not mint: continue
    if mint not in tokens: tokens[mint] = []
    tokens[mint].append(e)

high_conviction = {mint: evs for mint, evs in tokens.items() if any(e.get("e") == "buy" and float(e.get("qa") or 0) >= 20 for e in evs)}

SUPPLY = 1_000_000_000 # 1 Miliar Token (Standard Solana Memecoin)

try:
    with open("/home/bbliong/project/crypto-bot/data/dryrun-3scenarios-live.json") as f:
        live_data = json.load(f)
    s13_trades = live_data.get("s13", {}).get("closedTrades", [])
except:
    s13_trades = []

breakdown = []

for mint, evs in high_conviction.items():
    evs.sort(key=lambda x: x.get("t", 0))
    first_buy = next((e for e in evs if e.get("e") == "buy"), None)
    if not first_buy: continue
    
    sym = first_buy.get("bs") or first_buy.get("bn") or mint[:8]
    p_in = float(first_buy.get("pu") or 0)
    mcap_in = p_in * SUPPLY
    
    # Cek trade live S13
    mint_trades = [t for t in s13_trades if t.get("mint") == mint]
    mint_trades.sort(key=lambda x: x.get("closedAt", 0))
    
    if mint_trades:
        last_trade = mint_trades[-1]
        c_time = last_trade.get("closedAt", 0) / 1000
        near_ev = min(evs, key=lambda x: abs(x.get("t", 0) - c_time))
        p_s13_exit = float(near_ev.get("pu") or p_in)
        mcap_s13_exit = p_s13_exit * SUPPLY
        is_live_trade = True
    else:
        # Simulasi trade ke-20 (siklus 10)
        target_idx = min(20, len(evs)-1)
        p_s13_exit = float(evs[target_idx].get("pu") or p_in)
        mcap_s13_exit = p_s13_exit * SUPPLY
        is_live_trade = False

    all_prices = [float(e.get("pu") or 0) for e in evs if float(e.get("pu") or 0) > 0]
    peak_p = max(all_prices) if all_prices else p_in
    mcap_peak = peak_p * SUPPLY
    
    # Deteksi dump: 3 consecutive sells atau drop signifikan
    dump_p = p_in
    current_streak = 0
    dump_found = False
    
    for idx, e in enumerate(evs):
        if e.get("e") == "sell":
            current_streak += 1
            if current_streak >= 3:
                dump_p = float(e.get("pu") or 0)
                dump_found = True
                break
        else:
            current_streak = 0
            
    if not dump_found:
        peak_idx = evs.index(next(e for e in evs if float(e.get("pu") or 0) == peak_p))
        post_peak = [float(e.get("pu") or 0) for e in evs[peak_idx:] if float(e.get("pu") or 0) > 0]
        dump_p = min(post_peak) if post_peak else float(evs[-1].get("pu") or p_in)
        
    mcap_dump = dump_p * SUPPLY
    
    gain_s13 = ((mcap_s13_exit - mcap_in) / mcap_in * 100) if mcap_in > 0 else 0
    gain_peak = ((mcap_peak - mcap_in) / mcap_in * 100) if mcap_in > 0 else 0
    drop_dump = ((mcap_dump - mcap_peak) / mcap_peak * 100) if mcap_peak > 0 else 0
    
    breakdown.append({
        "symbol": sym,
        "mint": mint,
        "trades": len(evs),
        "mcap_in": mcap_in,
        "mcap_s13_exit": mcap_s13_exit,
        "mcap_peak": mcap_peak,
        "mcap_dump": mcap_dump,
        "gain_s13": gain_s13,
        "gain_peak": gain_peak,
        "drop_dump": drop_dump,
        "is_live": is_live_trade
    })

print("\n" + "="*105)
header = f"{'TOKEN':<10} | {'MCAP WHALE MASUK':<18} | {'MCAP EXIT S13 (10x)':<21} | {'MCAP PUNCAK PUMP':<18} | {'MCAP SAAT DUMP':<18} | {'STATUS'}"
print(header)
print("="*105)

# Tampilkan token live semalam terlebih dahulu
live_tokens = [b for b in breakdown if b["is_live"]]
non_live = [b for b in breakdown if not b["is_live"]]
non_live.sort(key=lambda x: x["trades"], reverse=True)

display_list = live_tokens + non_live[:12]

for b in display_list:
    sym = b["symbol"]
    s_in = f"${b['mcap_in']/1e3:,.1f}k"
    s_s13 = f"${b['mcap_s13_exit']/1e3:,.1f}k (+{b['gain_s13']:.0f}%)"
    s_pk = f"${b['mcap_peak']/1e3:,.1f}k (+{b['gain_peak']:.0f}%)"
    s_dp = f"${b['mcap_dump']/1e3:,.1f}k ({b['drop_dump']:.0f}%)"
    tag = "🔴 LIVE S13" if b["is_live"] else "⚪ Replay 30S"
    print(f"{sym:<10} | {s_in:<18} | {s_s13:<21} | {s_pk:<18} | {s_dp:<18} | {tag}")

avg_in = sum(b["mcap_in"] for b in breakdown) / len(breakdown)
avg_s13 = sum(b["mcap_s13_exit"] for b in breakdown) / len(breakdown)
avg_pk = sum(b["mcap_peak"] for b in breakdown) / len(breakdown)
avg_dp = sum(b["mcap_dump"] for b in breakdown) / len(breakdown)

print("="*105)
avg_line = f"{'RATA-RATA':<10} | ${avg_in/1e3:,.1f}k             | ${avg_s13/1e3:,.1f}k (+{(avg_s13-avg_in)/avg_in*100:.0f}%)      | ${avg_pk/1e3:,.1f}k (+{(avg_pk-avg_in)/avg_in*100:.0f}%)    | ${avg_dp/1e3:,.1f}k ({(avg_dp-avg_pk)/avg_pk*100:.0f}%)     |"
print(avg_line)
print("="*105)
