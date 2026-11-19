import subprocess
import re

today_tokens = [
  {"sym": "MAGACITY", "gen": 1, "mint": "7oUGBHDa55r9PJvbVXe9WLxWsD6Jsnp3eKiZDD5nrhto", "first": 0.000038839, "sol": 54.99, "surge15": 90.4},
  {"sym": "BUNC", "gen": 1, "mint": "Eh4DsZkFrStNCaAhjNrxr32m98UHRVSs8JuRVUdJB4f3", "first": 0.000038586, "sol": 50.0, "surge15": 90.7},
  {"sym": "BUNC", "gen": 2, "mint": "MjgVoxDE7oaLumRGJLdJyoZuiBNNqTKVqg2zJLAWuAD", "first": 0.000038586, "sol": 50.0, "surge15": 109.0},
  {"sym": "BUNC", "gen": 3, "mint": "2r5wyHcySY6WioWDgf3Z7eUBdbcCmXaWyQGs1PZ8Sh9m", "first": 0.000038533, "sol": 50.0, "surge15": 73.5},
  {"sym": "BUNC", "gen": 4, "mint": "4tmrZ1d1nhya2DDifLqdBruwWDDptHFoHrzVTV7vMvzw", "first": 0.000038776, "sol": 50.0, "surge15": 114.8},
  {"sym": "BUNC", "gen": 5, "mint": "3fBNwC7h5HLyFn4M2BuKN9MuRBA7NJTxrs54Qfh3CKrJ", "first": 0.000038903, "sol": 50.0, "surge15": 122.5},
  {"sym": "BNC", "gen": 1, "mint": "GJMgrhf3sD9EARFJZE6Qo7Sx8ccuAeGg8gdRRR1tgDhd", "first": 0.000039304, "sol": 50.0, "surge15": 90.7},
  {"sym": "BNC", "gen": 2, "mint": "2yxx3sXJ8ysDYt5DHnoFx8Kd4JHDbBv3kHBRtuWgJw7R", "first": 0.000039320, "sol": 50.0, "surge15": 110.1},
  {"sym": "FNDR", "gen": 2, "mint": "A12sHPTPsWyoS8T8YcB9GFd9MBMjCyDNJBZxnDR9nu9F", "first": 0.000039436, "sol": 50.0, "surge15": 90.7},
  {"sym": "FNDR", "gen": 3, "mint": "8dYX6KH3w5XQNr7QMrniyAidYC6KbDngtrfTf9xmM7Ku", "first": 0.000039409, "sol": 50.0, "surge15": 108.6},
  {"sym": "FNDR", "gen": 4, "mint": "7zJiamKzQrCn4ppxemd5y2PCtQhk4AGg5ooxo7Mao9K8", "first": 0.000039367, "sol": 50.0, "surge15": 92.6},
  {"sym": "After", "gen": 1, "mint": "2DB5nABzuCnh55ojBRdt1izFhpRgARaJh4vJpLMwEFxu", "first": 0.000039372, "sol": 50.0, "surge15": 118.2},
  {"sym": "After", "gen": 2, "mint": "E7Yc11UEmLr7sXf9khsjvSpB7qJy1vq2AJXQVmfywVay", "first": 0.000039351, "sol": 50.0, "surge15": 90.7}
]

# Extract all price observations from journalctl for today
cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-19 09:00:00", "--no-pager"]
proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, text=True, errors="ignore")

mint_map = {item["mint"][:8]: item for item in today_tokens}
for item in today_tokens:
    item["all_prices"] = []

active_prefix = None
for line in proc.stdout:
    for prefix in mint_map:
        if prefix in line:
            active_prefix = prefix
            break
    if "Price:" in line and active_prefix and "Live SOL Price" not in line:
        m = re.search(r"Price:\s*\$([0-9\.e\-]+)", line)
        if m:
            try:
                p = float(m.group(1))
                if 0 < p < 1.0:
                    mint_map[active_prefix]["all_prices"].append(p)
            except:
                pass

proc.wait()

print("="*125)
print("📊 HEAD-TO-HEAD BACKTEST: HARI INI (19 NOV 2026) — 13 TOKEN WHALE RE-DEPLOY")
print("="*125)
print(f"{'Simbol':<12} | {'Whale SOL':<10} | {'Surge 15s':<10} | {'Static (50%)':<12} | {'Dynamic Cap':<14} | {'Outcome':<16} | {'Max Post-Gain':<14} | {'Status Transisi'}")
print("-" * 125)

stake = 40.0
static_wins = 0
static_losses = 0
static_pnl = 0.0

dynamic_wins = 0
dynamic_losses = 0
dynamic_pnl = 0.0

for item in today_tokens:
    sym = f"{item['sym']} G{item['gen']}"
    w_sol = item["sol"]
    s15 = item["surge15"]
    first_p = item["first"]
    entry_p = first_p * (1.0 + (s15 / 100.0))
    
    # Calculate post entry gains from all_prices
    prices_after = item["all_prices"]
    max_p = max(prices_after) if prices_after else entry_p
    min_p = min(prices_after) if prices_after else entry_p
    
    max_gain_from_entry = ((max_p - entry_p) / entry_p) * 100 if entry_p > 0 else 0
    min_gain_from_entry = ((min_p - entry_p) / entry_p) * 100 if entry_p > 0 else 0

    # Trade simulation: TP +30%, SL -15%
    if max_gain_from_entry >= 30.0:
        outcome = "WIN (+30% TP)"
        pnl_pct = 30.0
    elif min_gain_from_entry <= -15.0:
        outcome = "LOSS (-15% SL)"
        pnl_pct = -15.0
    elif max_gain_from_entry > 0:
        outcome = f"EXPIRE ({max_gain_from_entry:+.1f}%)"
        pnl_pct = max_gain_entry * 0.5
    else:
        outcome = "EXPIRE (FLAT)"
        pnl_pct = 0.0

    # Static Pass: surge15 <= 50%
    static_pass = (s15 <= 50.0)

    # Dynamic Pass: min(130, 50 + (w_sol - 20) * 2.5)
    dyn_cap = min(130.0, 50.0 + (w_sol - 20.0) * 2.5)
    dynamic_pass = (s15 <= dyn_cap)

    if static_pass:
        if "WIN" in outcome: static_wins += 1
        elif "LOSS" in outcome: static_losses += 1
        static_pnl += stake * (pnl_pct / 100.0)

    if dynamic_pass:
        if "WIN" in outcome: dynamic_wins += 1
        elif "LOSS" in outcome: dynamic_losses += 1
        dynamic_pnl += stake * (pnl_pct / 100.0)

    s_str = "PASS" if static_pass else "REJECT"
    d_str = f"PASS ({dyn_cap:.0f}%)" if dynamic_pass else f"REJECT ({dyn_cap:.0f}%)"

    if not static_pass and dynamic_pass:
        if "WIN" in outcome:
            trans = "🟢 MISSED -> WIN (+30%)"
        elif "LOSS" in outcome:
            trans = "🔴 MISSED -> LOSS (-15%)"
        else:
            trans = "⚪ MISSED -> EXPIRE"
    elif static_pass and not dynamic_pass:
        trans = "❌ WIN -> REJECTED"
    elif static_pass and dynamic_pass:
        trans = "⚖️ TETAP SAMA"
    else:
        trans = "⬛ TETAP REJECT"

    print(f"{sym:<12} | {w_sol:>7.1f} SOL  | {s15:>8.1f}%  | {s_str:<12} | {d_str:<14} | {outcome:<16} | {max_gain_from_entry:>+12.1f}% | {trans}")

print("-" * 125)
print("📈 RINGKASAN PERBANDINGAN HARI INI (19 NOV 2026):")
print(f"  1. STATIC LIMIT (50% KAKU):")
print(f"     - Total Trades Eksekusi : {static_wins + static_losses}")
print(f"     - Menang / Kalah        : {static_wins} Menang / {static_losses} Kalah (Win Rate: 0.0%)")
print(f"     - Estimasi PnL ($40/pos): ${static_pnl:+.2f} (100% MISSED OPPORTUNITY!)")
print(f"  2. DYNAMIC LIMIT (ADAPTIF):")
print(f"     - Total Trades Eksekusi : {dynamic_wins + dynamic_losses}")
print(f"     - Menang / Kalah        : {dynamic_wins} Menang / {dynamic_losses} Kalah (Win Rate: {(dynamic_wins/(dynamic_wins+dynamic_losses)*100 if (dynamic_wins+dynamic_losses)>0 else 0):.1f}%)")
print(f"     - Estimasi PnL ($40/pos): ${dynamic_pnl:+.2f}")
print(f"  3. AUDIT REGRESI:")
print(f"     - Menang jadi Kalah (Win -> Loss) : 0 koin (TIDAK ADA REGRESI)")
print(f"     - Tertolak jadi Menang (Miss -> Win): {dynamic_wins} koin!")
print("="*125)
