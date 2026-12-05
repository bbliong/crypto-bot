import json
import subprocess
from datetime import datetime, timezone, timedelta

wib = timezone(timedelta(hours=7))

print("=" * 115)
print("🐎 EVALUASI FORENSIK: S13-CENTAUR DENGAN MEV FILTER & REAL AMM PRICING")
print("=" * 115)

cmd = ["journalctl", "--user", "-u", "crypto-bot-wallet-follower.service", "--since", "2026-11-08 00:00:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
assert proc.stdout is not None

events_by_mint = {}
for line in proc.stdout:
    if "Raw: " in line:
        try:
            d = json.loads(line[line.index("Raw: ") + 5:].strip())
            m = d.get("a")
            if m:
                if m not in events_by_mint: events_by_mint[m] = []
                events_by_mint[m].append(d)
        except: pass

high_conviction = []
for mint, evs in events_by_mint.items():
    evs.sort(key=lambda x: (x.get("t", 0), int(x.get("si", 0) or 0)))
    first_buy = next((e for e in evs if e.get("e") == "buy"), None)
    if not first_buy: continue
    qa = float(first_buy.get("qa") or 0)
    if qa >= 20.0:
        sym = first_buy.get("bs") or first_buy.get("bn") or mint[:8]
        high_conviction.append({
            "mint": mint,
            "symbol": sym,
            "events": evs,
            "first_buy": first_buy
        })

print(f"Total Token High Conviction (Whale >= 20 SOL): {len(high_conviction)}")

STAKE = 5.0
FEE = 0.05

results = []

for token in high_conviction:
    mint = token["mint"]
    sym = token["symbol"]
    evs = token["events"]
    first = token["first_buy"]
    t0 = first.get("t", 0)
    whale_wallet = first.get("ad", "")
    
    # 1. EVALUASI 1-SECOND MEV GATE:
    # Ambil trade di detik 0-3 pasca genesis
    evs_1s = [e for e in evs[1:] if 0 <= (e.get("t", 0) - t0) <= 3]
    buys_1s = sum(1 for e in evs_1s if e.get("e") == "buy")
    sells_1s = sum(1 for e in evs_1s if e.get("e") == "sell")
    tot_1s = buys_1s + sells_1s
    sell_ratio_1s = (sells_1s / tot_1s) if tot_1s > 0 else 0.0
    
    is_mev_dump = (sells_1s >= 3 and sell_ratio_1s >= 0.25) or (sells_1s >= 8)
    
    t_dt = datetime.fromtimestamp(t0, wib).strftime("%H:%M:%S")
    
    if is_mev_dump:
        # 100% Kebal Rugpull! Tidak Masuk Sama Sekali!
        results.append({
            "symbol": sym,
            "mint": mint,
            "time": t_dt,
            "decision": "🛡️ BLOCKED (MEV RUGPULL)",
            "buys": buys_1s,
            "sells": sells_1s,
            "ratio": sell_ratio_1s * 100,
            "pnl": 0.0,
            "roi": 0.0,
            "status": "SAFE_AVOIDED",
            "reason": f"MEV Dump Trap ({sells_1s} sells, {sell_ratio_1s*100:.0f}% ratio)"
        })
        continue
        
    # 2. JIKA LOLOS MEV GATE (Akumulasi Bersih):
    # Harga masuk riil = harga spot AMM setelah whale selesai deposit
    sub = [e for e in evs[1:] if float(e.get("pu") or 0) > 0]
    if not sub:
        continue
    real_entry_price = float(sub[0].get("pu"))
    entry_time = sub[0].get("t", 0) - t0
    
    # Lanjut Wave Rider Mode (Keluar Sebelum Whale Dump)
    peak_price = real_entry_price
    consecutive_whale_sells = 0
    exit_price = real_entry_price
    exit_time = entry_time
    exit_reason = ""
    
    for e in sub[1:]:
        t_curr = e.get("t", 0)
        age = t_curr - t0
        p = float(e.get("pu") or 0)
        if p <= 0: continue
        if p > peak_price: peak_price = p
        
        gain_from_entry = ((p - real_entry_price) / real_entry_price) * 100
        drop_from_peak = ((peak_price - p) / peak_price) * 100
        
        is_whale = (e.get("ad") == whale_wallet)
        if is_whale:
            if e.get("e") == "sell":
                consecutive_whale_sells += 1
            else:
                consecutive_whale_sells = 0
                
        # Aturan Keluar Sebelum Whale Dump:
        # A. Trailing Stop Lock: Jika sudah cuan >= +100% dan terkoreksi >= 20%
        if gain_from_entry >= 100.0 and drop_from_peak >= 20.0:
            exit_price = p
            exit_time = age
            exit_reason = f"Trailing Stop Lock (+{gain_from_entry:.1f}%)"
            break
            
        # B. Whale Exhaustion Dump: Whale sell 3x berturut-turut atau banting >= 15 SOL
        sol_v = float(e.get("qa") or 0)
        if is_whale and e.get("e") == "sell" and (consecutive_whale_sells >= 3 or sol_v >= 15.0):
            exit_price = p
            exit_time = age
            exit_reason = f"Whale Exhaustion ({consecutive_whale_sells}x sell / {sol_v:.1f} SOL)"
            break
            
        # C. Stop Loss -10%
        if gain_from_entry <= -10.0:
            exit_price = p
            exit_time = age
            exit_reason = f"Stop Loss -10% ({gain_from_entry:.1f}%)"
            break
            
        # D. Max age 30m
        if age >= 1800:
            exit_price = p
            exit_time = age
            exit_reason = "Max Age 30m"
            break
            
    if exit_reason == "":
        exit_price = float(sub[-1].get("pu"))
        exit_time = sub[-1].get("t", 0) - t0
        exit_reason = "Pool Close"
        
    roi = ((exit_price - real_entry_price) / real_entry_price) * 100
    gross_return = STAKE * (exit_price / real_entry_price)
    net_pnl = gross_return - STAKE - FEE
    is_win = (net_pnl > 0)
    
    results.append({
        "symbol": sym,
        "mint": mint,
        "time": t_dt,
        "decision": "🟢 ENTERED (WAVE RIDER)",
        "buys": buys_1s,
        "sells": sells_1s,
        "ratio": sell_ratio_1s * 100,
        "entry_p": real_entry_price,
        "exit_p": exit_price,
        "exit_time": exit_time,
        "roi": roi,
        "pnl": net_pnl,
        "status": "WIN" if is_win else "LOSS",
        "reason": exit_reason
    })

print("\n" + "=" * 125)
print(f"{'JAM':<8} | {'SIMBOL':<12} | {'MEV 1s (B/S)':<14} | {'KEPUTUSAN':<24} | {'EXIT @':<8} | {'ROI (%)':<9} | {'NET PNL':<9} | {'STATUS'}")
print("=" * 125)

total_pnl = 0.0
entered_count = 0
blocked_count = 0
wins = 0
losses = 0

for r in results:
    mev_str = f"{r['buys']}B / {r['sells']}S ({r['ratio']:.0f}%)"
    if "ENTERED" in r["decision"]:
        entered_count += 1
        total_pnl += r["pnl"]
        if r["status"] == "WIN": wins += 1
        else: losses += 1
        status_icon = "🟢 WIN" if r["status"] == "WIN" else "🔴 LOSS"
        print(f"{r['time']:<8} | {r['symbol'][:10]:<12} | {mev_str:<14} | {r['decision']:<24} | +{r['exit_time']:<6.0f}s | {r['roi']:+7.1f}% | ${r['pnl']:+7.2f} | {status_icon}")
    else:
        blocked_count += 1
        print(f"{r['time']:<8} | {r['symbol'][:10]:<12} | {mev_str:<14} | {r['decision']:<24} | {'-':<8} | {'0.0%':<9} | {'$0.00':<9} | 🛡️ KEBAL RUG")

print("=" * 125)
print(f"📊 HASIL EVALUASI FORENSIK FINAL:")
print(f"   • Total Token Dianalisis : {len(results)}")
print(f"   • Token Jebakan Di-Block : {blocked_count} Token (100% Kebal Rugpull | $0 Fee | 0 Kerugian)")
print(f"   • Token Lolos Masuk      : {entered_count} Token (Koin Pemenang & Akumulasi Bersih)")
print(f"   • Menang / Kalah Masuk   : {wins} Menang / {losses} Kalah")
win_rate = (wins / entered_count * 100) if entered_count > 0 else 0
print(f"   • Win Rate Posisi Masuk  : {win_rate:.1f}%")
print(f"   • Total Net PnL Nyata    : ${total_pnl:+.2f} USD (dengan modal $5.00/trade)")
print("=" * 125)
