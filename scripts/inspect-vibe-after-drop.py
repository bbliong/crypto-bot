import subprocess
import json
import re
from datetime import datetime, timezone, timedelta

wib = timezone(timedelta(hours=7))

cmd = ["journalctl", "--user", "-u", "crypto-bot-wallet-follower.service", "--since", "2026-11-10 11:07:00", "--until", "2026-11-10 11:45:00", "--no-pager"]
proc = subprocess.run(cmd, capture_output=True, text=True)

lines = proc.stdout.splitlines()

vibe1_mint = "AkSM8h6z"
vibe2_mint = "AsSsfuPL"

def parse_events(mint_prefix):
    events = []
    for l in lines:
        if mint_prefix in l and "GMGN WS RAW ITEM" in l:
            m = re.search(r"Raw:\s+({.*})", l)
            if m:
                d = json.loads(m.group(1))
                t = d.get("t", 0)
                dt = datetime.fromtimestamp(t, wib).strftime("%H:%M:%S")
                side = d.get("e").upper()
                sol = float(d.get("qa") or 0)
                usd = float(d.get("au") or 0)
                pu = float(d.get("pu") or 0)
                b = float(d.get("b") or 0)
                ad = d.get("ad")
                h = d.get("h", "")
                events.append({
                    "t": t, "dt": dt, "side": side, "sol": sol, "usd": usd, "pu": pu, "b": b, "ad": ad, "h": h
                })
    return events

e1 = parse_events(vibe1_mint)
e2 = parse_events(vibe2_mint)

print("="*105)
print("🔬 INVESTIGASI PERILAKU WHALE PASCA-DUMP PERTAMA (-16%) PADA VIBE GEN 1 & GEN 2")
print("="*105)

def analyze_token(events, name, drop_time_str):
    print(f"\n🪙 {name} (Total Trades Tercatat: {len(events)})")
    if not events:
        print("  Tidak ada event ditemukan.")
        return
        
    t0 = events[0]["t"]
    p0 = events[0]["pu"]
    print(f"  • Detik 0 ({events[0]['dt']} WIB): Whale Masuk {events[0]['sol']} SOL @ ${p0:.8f}")
    
    # Cari index saat drop terjadi
    idx_drop = next((i for i, e in enumerate(events) if e["dt"] >= drop_time_str and e["sol"] >= 5.0 and e["side"] == "SELL"), None)
    if idx_drop is None:
        idx_drop = 4 # fallback
        
    drop_ev = events[idx_drop]
    dt_drop = drop_ev["t"] - t0
    p_drop = drop_ev["pu"]
    print(f"\n  🚨 SAAT WHALE SELL BESAR (DROP):")
    print(f"     [{drop_ev['dt']} WIB | +{dt_drop}s] Whale SELL {drop_ev['sol']} SOL (${drop_ev['usd']:.2f}) @ ${p_drop:.8f}")
    
    # Cek transaksi-transaksi SETELAH drop
    after_drop = events[idx_drop+1:]
    buys_after = [e for e in after_drop if e["side"] == "BUY"]
    sells_after = [e for e in after_drop if e["side"] == "SELL"]
    
    sol_bought = sum(e["sol"] for e in buys_after)
    sol_sold = sum(e["sol"] for e in sells_after)
    
    print(f"\n  🔍 APA YANG TERJADI SETELAH DROP TERSEBUT?")
    print(f"     • Transaksi Pasca-Drop: {len(buys_after)}x BUY ({sol_bought:.2f} SOL) vs {len(sells_after)}x SELL ({sol_sold:.2f} SOL)")
    
    # Lihat 6 transaksi pertama persis setelah drop
    print(f"\n     • 8 Transaksi Pertama Persis Setelah Whale Jual Besar:")
    for i, e in enumerate(after_drop[:8], 1):
        dt_e = e["t"] - t0
        gain_vs_drop = ((e["pu"] - p_drop) / p_drop) * 100
        gain_vs_p0 = ((e["pu"] - p0) / p0) * 100
        print(f"       #{i} [{e['dt']} | +{dt_e:3d}s] {e['side']:4} {e['sol']:5.2f} SOL (${e['usd']:6.2f}) @ ${e['pu']:.8f} (vs Drop: {gain_vs_drop:+5.1f}% | vs Genesis: {gain_vs_p0:+5.1f}%)")
        
    # Cek Harga Tertinggi (Peak) setelah drop
    all_p_after = [e["pu"] for e in after_drop]
    if all_p_after:
        max_p_after = max(all_p_after)
        peak_ev = next(e for e in after_drop if e["pu"] == max_p_after)
        peak_gain_vs_drop = ((max_p_after - p_drop) / p_drop) * 100
        peak_gain_vs_p0 = ((max_p_after - p0) / p0) * 100
        dt_peak = peak_ev["t"] - t0
        print(f"\n     🏆 PUNCAK HARGA (ATH) PASCA-DROP:")
        print(f"        Harga Puncak : ${max_p_after:.8f} pada jam {peak_ev['dt']} WIB (+{dt_peak}s / +{dt_peak/60:.1f} menit)")
        print(f"        Kenaikan dari titik drop: +{peak_gain_vs_drop:.1f}%")
        print(f"        Kenaikan dari harga awal (Genesis): +{peak_gain_vs_p0:.1f}%")

analyze_token(e1, "VIBE GENERASI 1 (AkSM8h6z...)", "11:08:39")
analyze_token(e2, "VIBE GENERASI 2 (AsSsfuPL...)", "11:14:42")
