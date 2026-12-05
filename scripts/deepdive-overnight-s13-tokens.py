import json, subprocess

SUPPLY = 1_000_000_000 # 1 Miliar token

# Ambil log GMGN WS RAW ITEM
cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-09 00:00:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

events = []
for line in res.stdout.split("\n"):
    if "Raw: " in line:
        try:
            raw_json = line[line.index("Raw: ") + 5:].strip()
            data = json.loads(raw_json)
            events.append(data)
        except:
            pass

tokens_by_mint = {}
for e in events:
    mint = e.get("a")
    if not mint: continue
    if mint not in tokens_by_mint:
        tokens_by_mint[mint] = []
    tokens_by_mint[mint].append(e)

with open("data/s13_overnight_tokens.json") as f:
    token_meta_list = json.load(f)

analysis_results = []

for meta in token_meta_list:
    mint = meta["mint"]
    evs = tokens_by_mint.get(mint, [])
    evs.sort(key=lambda x: x.get("t", 0))
    if not evs: continue
    
    first_buy = next((e for e in evs if e.get("e") == "buy"), None)
    if not first_buy: continue
    t0 = first_buy.get("t", 0)
    p0 = float(first_buy.get("pu") or 0)
    mcap0 = p0 * SUPPLY
    sym = meta["symbol"]
    
    # Hitung metrik di Detik 90
    evs_90s = [e for e in evs if (e.get("t", 0) - t0) <= 90]
    trades_90s = len(evs_90s)
    buys_90s = [e for e in evs_90s if e.get("e") == "buy"]
    sells_90s = [e for e in evs_90s if e.get("e") == "sell"]
    
    sol_bought_90s = sum(float(e.get("qa") or 0) for e in buys_90s)
    sol_sold_90s = sum(float(e.get("qa") or 0) for e in sells_90s)
    net_sol_90s = sol_bought_90s - sol_sold_90s
    
    # Harga di detik 90 (atau harga trade terakhir jika koin mati sebelum 90s)
    if evs_90s:
        last_ev_90 = evs_90s[-1]
        t_last_90 = last_ev_90.get("t", 0) - t0
        p_90s = float(last_ev_90.get("pu") or p0)
    else:
        t_last_90 = 0
        p_90s = p0
        
    mcap_90s = p_90s * SUPPLY
    mcap_gain_90s = ((mcap_90s - mcap0) / mcap0 * 100) if mcap0 > 0 else 0
    
    # MCap Velocity di 90s (apakah harga bergerak atau diam/stagnan)
    prices_90s = [float(e.get("pu") or 0) for e in evs_90s if float(e.get("pu") or 0) > 0]
    min_p_90s = min(prices_90s) if prices_90s else p0
    max_p_90s = max(prices_90s) if prices_90s else p0
    volatility_90s = ((max_p_90s - min_p_90s) / min_p_90s * 100) if min_p_90s > 0 else 0
    
    # Metrik Sepanjang Masa Hidup Token
    dur_total = evs[-1].get("t", 0) - t0
    all_prices = [float(e.get("pu") or 0) for e in evs if float(e.get("pu") or 0) > 0]
    p_peak = max(all_prices) if all_prices else p0
    mcap_peak = p_peak * SUPPLY
    gain_peak = ((mcap_peak - mcap0) / mcap0 * 100) if mcap0 > 0 else 0
    
    # Status Akhir
    if dur_total < 120 and len(evs) <= 25:
        category = "🔴 RUGPULL / UMPAN"
    elif dur_total < 300:
        category = "🟡 SEDANG"
    else:
        category = "🟢 PEMENANG (Main Pool)"
        
    analysis_results.append({
        "symbol": sym,
        "mint": mint,
        "category": category,
        "dur_total": dur_total,
        "total_trades": len(evs),
        "mcap0": mcap0,
        "mcap_90s": mcap_90s,
        "mcap_gain_90s": mcap_gain_90s,
        "volatility_90s": volatility_90s,
        "trades_90s": trades_90s,
        "buys_90s": len(buys_90s),
        "sells_90s": len(sells_90s),
        "net_sol_90s": net_sol_90s,
        "mcap_peak": mcap_peak,
        "gain_peak": gain_peak,
        "t_last_90": t_last_90
    })

print("="*115)
print(f"{'TOKEN & GEN':<15} | {'KATEGORI':<18} | {'UMUR':<6} | {'MCAP AWAL':<10} | {'MCAP 90s':<10} | {'KENAIKAN 90s':<13} | {'SWING 90s':<10} | {'TRADES 90s':<10}")
print("="*115)

for r in analysis_results:
    sym = r["symbol"]
    cat = r["category"]
    dur = f"{r['dur_total']}s"
    mc0 = f"${r['mcap0']/1e3:.1f}k"
    mc90 = f"${r['mcap_90s']/1e3:.1f}k"
    gain90 = f"+{r['mcap_gain_90s']:.1f}%"
    sw90 = f"+{r['volatility_90s']:.1f}%"
    tr90 = f"{r['trades_90s']} (B:{r['buys_90s']}/S:{r['sells_90s']})"
    print(f"{sym:<15} | {cat:<18} | {dur:<6} | {mc0:<10} | {mc90:<10} | {gain90:<13} | {sw90:<10} | {tr90:<10}")

with open("data/deepdive_s13_90s_analysis.json", "w") as f:
    json.dump(analysis_results, f, indent=2)

print("\nData hasil analisis tersimpan di data/deepdive_s13_90s_analysis.json")
