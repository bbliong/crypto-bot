import importlib.util

spec = importlib.util.spec_from_file_location("backtest_module", "scripts/backtest-dynamic-limit-comparison.py")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
run_backtest = mod.run_backtest

results = run_backtest()
nov18 = [r for r in results if r['day'] == '2026-11-18' and r.get('events_count', 0) >= 5 and r['whale_sol'] >= 5]

print("="*110)
print(f"ANALISIS ATURAN HODL PADA DATA KEMARIN (18 NOV 2026) — Total: {len(nov18)} koin")
print("="*110)

# Koin yang DITOLAK oleh Rule HODL (karena whale jualan > $150 dalam 20 detik pertama)
rejected_by_hodl = [r for r in nov18 if r['whale_sold_usd_20s'] > 150]

print(f"\n🚫 KOIN YANG 'JADI TIDAK MASUK' KARENA WHALE TIDAK HODL (Jual > $150 di 20s): {len(rejected_by_hodl)} koin")
print(f"{'Waktu':<10} | {'Simbol':<10} | {'Whale SOL':<10} | {'Whale Jual':<12} | {'Surge 20s':<10} | {'Nasib Koin Jika Dipaksa Masuk'}")
print("-" * 110)

saved_from_loss = 0
missed_cuan = 0
for r in rejected_by_hodl:
    out = r.get('outcome', '')
    if "LOSS" in out or "FLAT" in out or r['max_gain_entry'] < 10:
        verdict = f"🛡️ TERHINDAR DARI JEBAKAN DUMP / LOSS ({r['max_gain_entry']:+.1f}%)"
        saved_from_loss += 1
    elif "WIN" in out:
        verdict = f"⚠️ TP +30% Terlewat (Whale cicil TP awal tapi koin lanjut naik)"
        missed_cuan += 1
    else:
        verdict = f"⚪ EXPIRE ({r['max_gain_entry']:+.1f}%)"
    
    print(f"{r['time']:<10} | {r['symbol'][:10]:<10} | {r['whale_sol']:>7.1f} SOL | ${r['whale_sold_usd_20s']:>9.0f}  | {r['surge_pct']:>8.1f}% | {verdict}")

print("-" * 110)
print(f"Ringkasan Koin yang Ditolak oleh Rule HODL:")
print(f"  - Sukses Menyelamatkan Bot dari Trap/Dump/Loss: {saved_from_loss} koin")
print(f"  - Peluang Runner yang Dilepas demi Keamanan   : {missed_cuan} koin")

# Bandingkan dengan koin yang DITERIMA karena Whale HODL
accepted_by_hodl = [r for r in nov18 if r['whale_sold_usd_20s'] <= 150 and r['dynamic_pass']]
print(f"\n🟢 KOIN YANG 'LOLOS MASUK' KARENA WHALE BENAR-BENAR HODL (Jual <= $150): {len(accepted_by_hodl)} koin")
print(f"{'Waktu':<10} | {'Simbol':<10} | {'Whale SOL':<10} | {'Whale Jual':<12} | {'Surge 20s':<10} | {'Hasil Eksekusi'}")
print("-" * 110)

wins = 0
losses = 0
expires = 0
for r in accepted_by_hodl:
    out = r.get('outcome', '')
    if "WIN" in out: wins += 1
    elif "LOSS" in out: losses += 1
    else: expires += 1
    print(f"{r['time']:<10} | {r['symbol'][:10]:<10} | {r['whale_sol']:>7.1f} SOL | ${r['whale_sold_usd_20s']:>9.0f}  | {r['surge_pct']:>8.1f}% | {out}")

print("-" * 110)
print(f"Hasil Eksekusi Koin Whale HODL Kemarin:")
print(f"  - WIN (+30% Net TP) : {wins} koin")
print(f"  - LOSS (-15% SL)    : {losses} koin")
print(f"  - EXPIRE / FLAT     : {expires} koin")
print(f"  - WIN RATE MURNI    : {(wins/(wins+losses)*100 if (wins+losses)>0 else 0):.1f}%")
