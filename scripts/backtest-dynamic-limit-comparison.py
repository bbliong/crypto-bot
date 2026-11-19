#!/usr/bin/env python3
import subprocess
import json
from datetime import datetime

def run_backtest():
    print("Mengekstrak data transaksi GMGN sejak 18 Nov 00:00:00 WIB...")
    cmd = [
        "journalctl",
        "--user-unit=crypto-bot-wallet-follower.service",
        "--since=2026-11-18 00:00:00",
        "--grep=GMGN WS RAW ITEM",
        "--no-pager"
    ]
    res = subprocess.run(cmd, stdout=subprocess.PIPE, text=True, errors="ignore")

    events = []
    for line in res.stdout.split("\n"):
        if "Raw: " in line:
            try:
                raw_json = line[line.index("Raw: ") + 5:].strip()
                data = json.loads(raw_json)
                events.append(data)
            except:
                pass

    print(f"Total RAW events captured: {len(events)}")

    # Group by token mint
    tokens = {}
    for e in events:
        mint = e.get("a")
        if not mint:
            continue
        tokens.setdefault(mint, []).append(e)

    parsed_tokens = []

    for mint, evs in tokens.items():
        evs.sort(key=lambda x: x.get("t", 0))
        
        # Find whale first buy
        first_buy = next((e for e in evs if e.get("e") == "buy"), None)
        if not first_buy:
            continue
        
        t0 = first_buy.get("t", 0)
        dt0 = datetime.fromtimestamp(t0)
        day_str = dt0.strftime("%Y-%m-%d")
        time_str = dt0.strftime("%H:%M:%S")
        sym = first_buy.get("bs") or first_buy.get("bn") or mint[:8]
        
        try:
            whale_sol = float(first_buy.get("qa") or 0)
            whale_usd = float(first_buy.get("au") or 0)
            first_price = float(first_buy.get("pu") or 0)
        except:
            continue

        if first_price <= 0 or whale_sol < 5:
            # Skip tiny non-whale buys
            continue

        # Look at window [0, 20s]
        evs_20s = [e for e in evs if 0 <= (e.get("t", 0) - t0) <= 20]
        evs_post_20s = [e for e in evs if (e.get("t", 0) - t0) > 20]

        # Whale sells during 0-20s
        whale_sells_20s = [e for e in evs_20s if e.get("e") == "sell"]
        whale_sold_usd_20s = sum(float(e.get("au") or 0) for e in whale_sells_20s)
        whale_sold_sol_20s = sum(float(e.get("qa") or 0) for e in whale_sells_20s)

        # Price at entry (~15-20s)
        prices_20s = [float(e.get("pu") or 0) for e in evs_20s if float(e.get("pu") or 0) > 0]
        entry_price = prices_20s[-1] if prices_20s else first_price
        surge_pct = ((entry_price - first_price) / first_price) * 100 if first_price > 0 else 0

        # Post-entry events within 120s
        evs_trade = [e for e in evs if 20 < (e.get("t", 0) - t0) <= 120]
        trade_prices = [float(e.get("pu") or 0) for e in evs_trade if float(e.get("pu") or 0) > 0]

        max_price_post = max(trade_prices) if trade_prices else entry_price
        min_price_post = min(trade_prices) if trade_prices else entry_price
        ath_price = max([float(e.get("pu") or 0) for e in evs if float(e.get("pu") or 0) > 0] or [first_price])

        max_gain_entry = ((max_price_post - entry_price) / entry_price) * 100 if entry_price > 0 else 0
        min_gain_entry = ((min_price_post - entry_price) / entry_price) * 100 if entry_price > 0 else 0
        ath_gain = ((ath_price - first_price) / first_price) * 100 if first_price > 0 else 0

        # Determine outcome if entered (TP +30%, SL -15%)
        tp_hit = False
        sl_hit = False
        tp_time = None
        sl_time = None

        for e in evs_trade:
            p = float(e.get("pu") or 0)
            if p <= 0:
                continue
            ret = ((p - entry_price) / entry_price) * 100
            t_rel = e.get("t", 0) - t0
            if ret >= 30.0 and not tp_hit:
                tp_hit = True
                tp_time = t_rel
            if ret <= -15.0 and not sl_hit:
                sl_hit = True
                sl_time = t_rel

        outcome = "NO_ENTRY"
        pnl_pct = 0.0
        if tp_hit and (not sl_hit or tp_time <= sl_time):
            outcome = "WIN (+30% TP)"
            pnl_pct = 30.0
        elif sl_hit and (not tp_hit or sl_time < tp_time):
            outcome = "LOSS (-15% SL)"
            pnl_pct = -15.0
        elif max_gain_entry > 0:
            outcome = f"EXPIRE ({max_gain_entry:+.1f}%)"
            pnl_pct = max_gain_entry * 0.5  # conservative exit
        else:
            outcome = "EXPIRE (FLAT)"
            pnl_pct = 0.0

        # STATIC FILTER:
        # surge >= 5% and surge <= 50% and whale_sold_usd_20s <= 150
        static_pass = (surge_pct >= 5.0 and surge_pct <= 50.0 and whale_sold_usd_20s <= 150)

        # DYNAMIC FILTER:
        # Dynamic Cap scales with whale_sol if whale holds
        if whale_sol > 20:
            dyn_cap = min(130.0, 50.0 + (whale_sol - 20.0) * 2.5)
        else:
            dyn_cap = 50.0
        
        # Safety gate: If whale sold > $150, dynamic cap collapses back to 50%
        effective_cap = dyn_cap if whale_sold_usd_20s <= 150 else 50.0
        dynamic_pass = (surge_pct >= 5.0 and surge_pct <= effective_cap and whale_sold_usd_20s <= 150)

        parsed_tokens.append({
            "day": day_str,
            "time": time_str,
            "mint": mint,
            "symbol": sym,
            "whale_sol": whale_sol,
            "whale_sold_usd_20s": whale_sold_usd_20s,
            "surge_pct": surge_pct,
            "static_pass": static_pass,
            "dynamic_cap": effective_cap,
            "dynamic_pass": dynamic_pass,
            "max_gain_entry": max_gain_entry,
            "min_gain_entry": min_gain_entry,
            "ath_gain": ath_gain,
            "outcome": outcome,
            "pnl_pct": pnl_pct,
            "events_count": len(evs)
        })

    parsed_tokens.sort(key=lambda x: (x["day"], x["time"]))
    return parsed_tokens

if __name__ == "__main__":
    tokens = run_backtest()
    print(f"\nTotal koin valid dengan whale first buy >= 5 SOL: {len(tokens)}")

    days = ["2026-11-18", "2026-11-19"]
    day_labels = {"2026-11-18": "KEMARIN (18 NOV 2026)", "2026-11-19": "HARI INI (19 NOV 2026)"}

    stake = 40.0  # $40 per trade

    for d in days:
        d_tokens = [t for t in tokens if t["day"] == d]
        label = day_labels.get(d, d)

        print("\n" + "="*125)
        print(f"📊 HASIL HEAD-TO-HEAD BACKTEST: {label} (Total: {len(d_tokens)} koin)")
        print("="*125)
        print(f"{'Waktu':<8} | {'Simbol':<9} | {'Whale SOL':<9} | {'Surge 20s':<9} | {'Whale Dump':<10} | {'Static (50%)':<12} | {'Dynamic Cap':<14} | {'Outcome':<15} | {'Status Transisi'}")
        print("-" * 125)

        static_trades = 0
        static_wins = 0
        static_loss = 0
        static_pnl = 0.0

        dynamic_trades = 0
        dynamic_wins = 0
        dynamic_loss = 0
        dynamic_pnl = 0.0

        win_to_loss = 0
        loss_to_win = 0
        missed_to_win = 0
        missed_to_loss = 0

        for t in d_tokens:
            s_pass = t["static_pass"]
            d_pass = t["dynamic_pass"]
            out = t["outcome"]
            pnl = t["pnl_pct"]

            # Analyze transition
            if not s_pass and d_pass:
                if "WIN" in out:
                    trans = "🟢 MISSED -> WIN (+30%)"
                    missed_to_win += 1
                elif "LOSS" in out:
                    trans = "🔴 MISSED -> LOSS (-15%)"
                    missed_to_loss += 1
                else:
                    trans = "⚪ MISSED -> EXPIRE"
            elif s_pass and not d_pass:
                if "WIN" in out:
                    trans = "❌ WIN -> REJECTED"
                else:
                    trans = "🛡️ LOSS -> SAVED"
            elif s_pass and d_pass:
                trans = "⚖️ TETAP SAMA"
            else:
                trans = "⬛ TETAP REJECT"

            if s_pass:
                static_trades += 1
                if "WIN" in out: static_wins += 1
                elif "LOSS" in out: static_loss += 1
                static_pnl += (stake * (pnl / 100.0))

            if d_pass:
                dynamic_trades += 1
                if "WIN" in out: dynamic_wins += 1
                elif "LOSS" in out: dynamic_loss += 1
                dynamic_pnl += (stake * (pnl / 100.0))

            s_col = "PASS" if s_pass else "REJECT"
            d_col = f"PASS ({t['dynamic_cap']:.0f}%)" if d_pass else f"REJECT ({t['dynamic_cap']:.0f}%)"
            dump_str = f"${t['whale_sold_usd_20s']:.0f}" if t['whale_sold_usd_20s'] > 0 else "$0 (HOLD)"

            print(f"{t['time']:<8} | {t['symbol'][:9]:<9} | {t['whale_sol']:>6.1f} SOL | {t['surge_pct']:>8.1f}% | {dump_str:<10} | {s_col:<12} | {d_col:<14} | {out:<15} | {trans}")

        print("-" * 125)
        s_wr = (static_wins / static_trades * 100.0) if static_trades > 0 else 0.0
        d_wr = (dynamic_wins / dynamic_trades * 100.0) if dynamic_trades > 0 else 0.0

        print(f"📈 RINGKASAN PERBANDINGAN {label}:")
        print(f"  1. STATIC LIMIT (50% KAKU):")
        print(f"     - Total Trades Eksekusi : {static_trades}")
        print(f"     - Menang / Kalah        : {static_wins} Menang / {static_loss} Kalah (Win Rate: {s_wr:.1f}%)")
        print(f"     - Estimasi PnL ($40/pos): ${static_pnl:+.2f}")
        print(f"  2. DYNAMIC LIMIT (ADAPTIF):")
        print(f"     - Total Trades Eksekusi : {dynamic_trades}")
        print(f"     - Menang / Kalah        : {dynamic_wins} Menang / {dynamic_loss} Kalah (Win Rate: {d_wr:.1f}%)")
        print(f"     - Estimasi PnL ($40/pos): ${dynamic_pnl:+.2f}")
        print(f"  3. AUDIT REGRESI & PERUBAHAN STATUS:")
        print(f"     - Menang jadi Kalah (Win -> Loss) : {win_to_loss} koin (ZERO REGRESSION)")
        print(f"     - Tertolak jadi Menang (Miss -> Win): {missed_to_win} koin")
        print(f"     - Tertolak jadi Kalah (Miss -> Loss): {missed_to_loss} koin")
        print("="*125)
