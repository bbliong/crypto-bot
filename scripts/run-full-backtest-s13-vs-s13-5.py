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

# Filter token High Conviction (Whale First Buy >= 20 SOL / >= $1800)
high_conviction = {}
for mint, evs in tokens.items():
    evs.sort(key=lambda x: x.get("t", 0))
    first_buy = next((e for e in evs if e.get("e") == "buy"), None)
    if first_buy and (float(first_buy.get("qa") or 0) >= 20 or float(first_buy.get("au") or 0) >= 1800):
        high_conviction[mint] = evs

print(f"Total Token High Conviction (Whale 30 SOL) Dianalisis: {len(high_conviction)}")

stake = 5.0
gas_fee = 0.05 # Solana DEX swap roundtrip fee ($0.025 in + $0.025 out)

# Backtest Runner Function
def run_simulation(mint, evs, mode="S13_5"):
    first_buy = next((e for e in evs if e.get("e") == "buy"), None)
    if not first_buy: return None
    t0 = first_buy.get("t", 0)
    initial_tokens = float(first_buy.get("ba") or 0)
    sym = evs[0].get("bs") or evs[0].get("bn") or mint[:8]
    
    consecutive_sells = 0
    in_pos = False
    entry_p = 0
    entry_t = 0
    cycles = 0
    wins = 0
    losses = 0
    trades_list = []
    status = "ACTIVE"
    term_reason = ""
    last_exit_t = 0
    
    for idx, e in enumerate(evs):
        if idx == 0: continue
        t = e.get("t", 0)
        age = t - t0
        ev_type = e.get("e")
        price = float(e.get("pu") or 0)
        cur_bal = float(e.get("b") or 0)
        sold_usd = float(e.get("au") or 0)
        sold_pct = ((initial_tokens - cur_bal) / initial_tokens * 100) if initial_tokens > 0 else 0
        
        if status != "ACTIVE": break
        
        # S13: Cek batas 10 siklus
        if mode == "S13" and cycles >= 10 and not in_pos:
            status = "TERMINATED"
            term_reason = "MAX_10_CYCLES_REACHED"
            break
            
        # S13: Cek batas waktu 15m (900s) | S13.5: Cek batas waktu 10m (600s)
        max_age = 900 if mode == "S13" else 600
        if age >= max_age:
            status = "TERMINATED"
            term_reason = f"MAX_AGE_{max_age//60}M_TIMEOUT"
            if in_pos:
                gain = (price - entry_p) / entry_p * 100 if entry_p > 0 else 0
                net_pnl = (stake * gain / 100) - gas_fee
                is_win = net_pnl >= 0
                if is_win: wins += 1
                else: losses += 1
                trades_list.append({"cycle": cycles, "gain": gain, "pnl": net_pnl, "win": is_win, "reason": term_reason})
                in_pos = False
            break

        # S13: Dump >= 40% | S13.5: Dump >= 35%
        dump_threshold = 40.0 if mode == "S13" else 35.0
        if sold_pct >= dump_threshold:
            status = "TERMINATED"
            term_reason = f"CUM_DUMP_{sold_pct:.1f}%"
            if in_pos:
                gain = (price - entry_p) / entry_p * 100 if entry_p > 0 else 0
                net_pnl = (stake * gain / 100) - gas_fee
                is_win = net_pnl >= 0
                if is_win: wins += 1
                else: losses += 1
                trades_list.append({"cycle": cycles, "gain": gain, "pnl": net_pnl, "win": is_win, "reason": term_reason})
                in_pos = False
            break

        if ev_type == "sell":
            consecutive_sells += 1
            
            # Khusus S13.5: Rem 3 Consecutive Sells & Single Sell >= $300
            if mode == "S13_5":
                if consecutive_sells >= 3:
                    status = "TERMINATED"
                    term_reason = "3_CONSECUTIVE_SELLS"
                    if in_pos:
                        gain = (price - entry_p) / entry_p * 100 if entry_p > 0 else 0
                        net_pnl = (stake * gain / 100) - gas_fee
                        is_win = net_pnl >= 0
                        if is_win: wins += 1
                        else: losses += 1
                        trades_list.append({"cycle": cycles, "gain": gain, "pnl": net_pnl, "win": is_win, "reason": term_reason})
                        in_pos = False
                    break
                if sold_usd >= 300.0:
                    status = "TERMINATED"
                    term_reason = f"LARGE_SELL_${sold_usd:.0f}"
                    if in_pos:
                        gain = (price - entry_p) / entry_p * 100 if entry_p > 0 else 0
                        net_pnl = (stake * gain / 100) - gas_fee
                        is_win = net_pnl >= 0
                        if is_win: wins += 1
                        else: losses += 1
                        trades_list.append({"cycle": cycles, "gain": gain, "pnl": net_pnl, "win": is_win, "reason": term_reason})
                        in_pos = False
                    break

            # Jika sedang pegang posisi, cek Stop-Loss -10%
            if in_pos:
                gain = (price - entry_p) / entry_p * 100 if entry_p > 0 else 0
                if gain <= -10.0:
                    net_pnl = (stake * gain / 100) - gas_fee
                    losses += 1
                    trades_list.append({"cycle": cycles, "gain": gain, "pnl": net_pnl, "win": False, "reason": "STOP_LOSS_10%"})
                    in_pos = False
                    last_exit_t = t
            else:
                # Masuk beli di lembah:
                # S13: Selama sold_pct < 35% dan cooldown 3s lolos
                # S13.5: HANYA jika consecutive_sells === 1 (Freeze jika >= 2) dan single sell < $250
                can_buy = False
                if mode == "S13":
                    can_buy = (sold_pct < 35.0 and (t - last_exit_t) >= 3 and price > 0)
                else: # S13_5
                    can_buy = (consecutive_sells == 1 and sold_usd < 250.0 and sold_pct < 35.0 and (t - last_exit_t) >= 3 and price > 0)
                
                if can_buy:
                    in_pos = True
                    entry_p = price
                    entry_t = t
                    cycles += 1

        else: # BUY event
            consecutive_sells = 0
            if in_pos:
                gain = (price - entry_p) / entry_p * 100 if entry_p > 0 else 0
                # Dump on buyback if gain >= 4% or price >= entry
                if gain >= 4.0 or price >= entry_p:
                    net_pnl = (stake * gain / 100) - gas_fee
                    wins += 1
                    trades_list.append({"cycle": cycles, "gain": gain, "pnl": net_pnl, "win": True, "reason": "DUMP_ON_BUYBACK"})
                    in_pos = False
                    last_exit_t = t
                elif gain <= -10.0:
                    net_pnl = (stake * gain / 100) - gas_fee
                    losses += 1
                    trades_list.append({"cycle": cycles, "gain": gain, "pnl": net_pnl, "win": False, "reason": "STOP_LOSS_10%"})
                    in_pos = False
                    last_exit_t = t

    # Jika sesi berakhir dan masih memegang posisi
    if in_pos:
        last_p = float(evs[-1].get("pu") or entry_p)
        gain = (last_p - entry_p) / entry_p * 100 if entry_p > 0 else 0
        net_pnl = (stake * gain / 100) - gas_fee
        is_win = net_pnl >= 0
        if is_win: wins += 1
        else: losses += 1
        trades_list.append({"cycle": cycles, "gain": gain, "pnl": net_pnl, "win": is_win, "reason": "SESSION_END"})
        in_pos = False

    tot_pnl = sum(tr["pnl"] for tr in trades_list)
    return {
        "mint": mint,
        "symbol": sym,
        "mode": mode,
        "cycles": cycles,
        "wins": wins,
        "losses": losses,
        "pnl": tot_pnl,
        "term_reason": term_reason or "SESSION_COMPLETED",
        "trades": trades_list
    }

results_s13 = []
results_s13_5 = []

for mint, evs in high_conviction.items():
    r13 = run_simulation(mint, evs, mode="S13")
    r13_5 = run_simulation(mint, evs, mode="S13_5")
    if r13: results_s13.append(r13)
    if r13_5: results_s13_5.append(r13_5)

# Print Summary Comparison Table
print("\n" + "="*80)
print(f"{'TOKEN':<10} | {'S13 SIKLUS':<10} {'S13 W/L':<8} {'S13 PNL':<10} | {'S13.5 SIKLUS':<12} {'S13.5 W/L':<10} {'S13.5 PNL':<11} | {'TERMINATE S13.5'}")
print("="*80)

for i in range(len(results_s13)):
    r13 = results_s13[i]
    r135 = results_s13_5[i]
    sym = r13["symbol"]
    s13_wl = f"{r13['wins']}/{r13['losses']}"
    s135_wl = f"{r135['wins']}/{r135['losses']}"
    print(f"{sym:<10} | {r13['cycles']:<10d} {s13_wl:<8} ${r13['pnl']:<+9.2f} | {r135['cycles']:<12d} {s135_wl:<10} ${r135['pnl']:<+10.2f} | {r135['term_reason']}")

tot_c13 = sum(r["cycles"] for r in results_s13)
tot_w13 = sum(r["wins"] for r in results_s13)
tot_l13 = sum(r["losses"] for r in results_s13)
tot_pnl13 = sum(r["pnl"] for r in results_s13)

tot_c135 = sum(r["cycles"] for r in results_s13_5)
tot_w135 = sum(r["wins"] for r in results_s13_5)
tot_l135 = sum(r["losses"] for r in results_s13_5)
tot_pnl135 = sum(r["pnl"] for r in results_s13_5)

wr13 = (tot_w13 / (tot_w13 + tot_l13) * 100) if (tot_w13 + tot_l13) > 0 else 0
wr135 = (tot_w135 / (tot_w135 + tot_l135) * 100) if (tot_w135 + tot_l135) > 0 else 0

print("="*80)
print(f"{'TOTAL RANGKUMAN':<10} | {tot_c13:<10d} {tot_w13}/{tot_l13} ({wr13:.1f}%) ${tot_pnl13:<+9.2f} | {tot_c135:<12d} {tot_w135}/{tot_l135} ({wr135:.1f}%) ${tot_pnl135:<+10.2f} |")
print("="*80)
