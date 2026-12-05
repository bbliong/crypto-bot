import json
import subprocess

cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-08 00:00:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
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

print(f"Total tokens in log: {len(events_by_mint)}")

# Bandingkan lintasan harga dari detik 1 s/d detik 30
def inspect_trajectory(mint, name, category):
    evs = events_by_mint.get(mint, [])
    if not evs: return
    evs.sort(key=lambda x: (x.get("t", 0), int(x.get("si", 0) or 0)))
    first_buy = next((e for e in evs if e.get("e") == "buy"), None)
    if not first_buy: return
    t0 = first_buy.get("t", 0)
    whale_sol = float(first_buy.get("qa") or 0)
    
    # Harga riil saat follower bot masuk (trade pertama pasca whale)
    sub = [e for e in evs[1:] if float(e.get("pu") or 0) > 0]
    if not sub: return
    p_entry_real = float(sub[0].get("pu"))
    t_entry = sub[0].get("t", 0) - t0
    
    # Cek harga di detik 10, detik 20, detik 30
    def get_price_at(sec):
        sub_sec = [e for e in evs if (e.get("t", 0) - t0) <= sec and float(e.get("pu") or 0) > 0]
        return float(sub_sec[-1].get("pu")) if sub_sec else p_entry_real

    p_10s = get_price_at(10)
    p_20s = get_price_at(20)
    p_30s = get_price_at(30)
    
    gain_10s = ((p_10s - p_entry_real) / p_entry_real) * 100
    gain_20s = ((p_20s - p_entry_real) / p_entry_real) * 100
    gain_30s = ((p_30s - p_entry_real) / p_entry_real) * 100
    
    all_p = [float(e.get("pu") or 0) for e in evs if float(e.get("pu") or 0) > 0]
    p_peak = max(all_p) if all_p else p_entry_real
    max_gain = ((p_peak - p_entry_real) / p_entry_real) * 100
    
    cat_icon = "🟢" if category == "RUNNER" else "🔴"
    print(f"{cat_icon} {name:<18} | Entry (${p_entry_real:.8f} @ +{t_entry}s) | 10s: {gain_10s:+5.1f}% | 20s: {gain_20s:+5.1f}% | 30s: {gain_30s:+5.1f}% | PEAK: {max_gain:+6.1f}%")

print("\n" + "="*95)
print("ANALISIS LINTASAN HARGA RIIL DARI TITIK MASUK BOT (PASCA-WHALE):")
print("="*95)

winners = [
    ("FUr5mtyCEdS7wJQvtU9PdFeagwNxrxFNWDTMtfJKSzux", "BTC Gen 1", "RUNNER"),
    ("FKNUUwT5Sd4r7Jh28W1zXX6Z8KWVttvT7zfyHPq6ULrC", "BTC Gen 2", "RUNNER"),
    ("Es3DeJ3B4DP8xr3B9saJHXyjGmXr24st3Jeyyi1GBtxC", "STOKE", "RUNNER"),
    ("BxuQDpS3SkeQi8npYJ466hFkrZin5ARTgJMzctdq7EYf", "NVIDIH", "RUNNER"),
    ("4viip4K7GLwxEJJK8LX4U9NCxjs2gRWRohyTG2WbcMP", "PUSSY", "RUNNER"),
    ("4d9vyC8y99hbVaPMQCxoEmv46E4JJukfizSABdRMD9yU", "SP500 Gen 2", "RUNNER"),
    ("CsvsmGM3usM4W7sD9UEa5MEcrAs7yZ9YgsHAHKoNczeg", "Pepetide G1", "RUNNER"),
    ("2cPZUG2SeEethK5sWMt1GcnVxe1v57rHFRxc61ToR2i7", "Pepetide G2", "RUNNER")
]

rugs = [
    ("3J5CAHt7oKtGa85DXPMF87RsFAPR7eAkG2YdNNcsXe1M", "Trademark Gen 1", "RUG"),
    ("D43Sn8ye9nqF2KHziSDGuZU8YmYiHQeQ5CCX59mNjAby", "Trademark Gen 2", "RUG"),
    ("GVjwMM3d9yFS1nb2ta2Lwufai6RYmv5ts4nFBrYha9Qi", "Trademark Gen 3", "RUG"),
    ("6KgghXcNGRPZhZLg8VxQczXw1T2MeYQ2T9WB7Yw33rJG", "SP500 Gen 1", "RUG"),
    ("F34sSRVsrFMbZVptvy8XGYy4D4HhSnXGw8DGxnVcBxef", "CULPER", "RUG"),
    ("A6Z9VggHSqBmHiU85KeHTb2VN7kVGJriHupadKpbcoom", "AI Gen 2", "RUG"),
    ("CqqW58Cg9YmCAVvPWXHqngqqy9Wx9Zniev6djewFT21U", "RING Gen 1", "RUG"),
    ("5VPxBPm6psMeWEXZgAve4o87VdJ9f7ovJuUMsWebjikq", "RING Gen 2", "RUG"),
    ("Goh4ZhFavJoGEr2reYTUowARLdbLyLBjX63mbiZHRcSv", "RING Gen 3", "RUG"),
    ("As7LtfBTj7a5yZt84eW9p3H7tV7a4o9R8rE5m2k7m9L", "CURVD Gen 1", "RUG")
]

print("\n--- KELOMPOK KOIN RUNNER (PEMENANG) ---")
for m, n, c in winners: inspect_trajectory(m, n, c)

print("\n--- KELOMPOK KOIN RUGPULL (KILAT) ---")
for m, n, c in rugs: inspect_trajectory(m, n, c)
