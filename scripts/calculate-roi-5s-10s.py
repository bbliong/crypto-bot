import json, subprocess

cmd = ["journalctl", "--user-unit=crypto-bot-wallet-follower.service", "--since=2026-11-09 00:00:00", "--grep=GMGN WS RAW ITEM", "--no-pager"]
res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

events = []
for line in res.stdout.split("\n"):
    if "Raw: " in line:
        try:
            d = json.loads(line[line.index("Raw: ") + 5:].strip())
            events.append(d)
        except: pass

tokens_by_mint = {}
for e in events:
    mint = e.get("a")
    if not mint: continue
    if mint not in tokens_by_mint: tokens_by_mint[mint] = []
    tokens_by_mint[mint].append(e)

rugpull_tokens = [
    {"name": "Trademark Gen 1", "mint": "3J5CAHt7oKtGa85D"},
    {"name": "Trademark Gen 2", "mint": "D43Sn8ye9nqF2KHz"},
    {"name": "SP500 Gen 1", "mint": "6KgghXcNGRPZhZLg"},
    {"name": "Trademark Gen 3", "mint": "GVjwMM3d9yFS1nb2"},
    {"name": "AI Gen 2", "mint": "A6Z9VggHSqBmHiU8"},
    {"name": "CULPER Gen 1", "mint": "F34sSRVsrFMbZVpt"}
]

winner_tokens = [
    {"name": "BTC Gen 1", "mint": "FUr5mtyCEdS7wJQv"},
    {"name": "BTC Gen 2", "mint": "FKNUUwT5Sd4r7Jh2"},
    {"name": "STOKE", "mint": "Es3DeJ3B4DP8xr3B"},
    {"name": "NVIDIH", "mint": "BxuQDpS3SkeQi8np"},
    {"name": "PUSSY", "mint": "4viip4K7GLwxEJJK"},
    {"name": "SP500 Gen 2", "mint": "4d9vyC8y99hbVaPM"},
    {"name": "Trademark Gen 4", "mint": "PEY1xp5FJKh9vroL"},
    {"name": "AI Gen 1", "mint": "DGzftTVEGe9BN2AX"},
    {"name": "QUINN Gen 1", "mint": "GxYLVUNat5Cn6MDU"},
    {"name": "QUINN Gen 2", "mint": "6Yu2NyeDv77D1zKM"}
]

def find_evs(pattern):
    for m, evs in tokens_by_mint.items():
        if m.startswith(pattern) or pattern in m:
            return m, evs
    return None, []

def analyze_roi_at_5_10(name, pattern, category):
    m, evs = find_evs(pattern)
    if not evs:
        return None
    evs.sort(key=lambda x: x.get("t", 0))
    first_buy = next((e for e in evs if e.get("e") == "buy"), None)
    if not first_buy: return None
    t0 = first_buy.get("t", 0)
    p0 = float(first_buy.get("pu") or 0)
    if p0 <= 0: return None
    
    # Detik <= 5
    evs_5s = [e for e in evs if 0 <= (e.get("t", 0) - t0) <= 5 and float(e.get("pu") or 0) > 0]
    p_5s = float(evs_5s[-1].get("pu")) if evs_5s else p0
    roi_5s = ((p_5s - p0) / p0) * 100
    
    # Detik <= 10
    evs_10s = [e for e in evs if 0 <= (e.get("t", 0) - t0) <= 10 and float(e.get("pu") or 0) > 0]
    p_10s = float(evs_10s[-1].get("pu")) if evs_10s else p_5s
    roi_10s = ((p_10s - p0) / p0) * 100
    
    dur_total = evs[-1].get("t", 0) - t0
    
    return {
        "name": name,
        "category": category,
        "p0": p0,
        "p_5s": p_5s,
        "roi_5s": roi_5s,
        "p_10s": p_10s,
        "roi_10s": roi_10s,
        "dur_total": dur_total,
        "t_5s_actual": (evs_5s[-1].get("t", 0) - t0) if evs_5s else 0,
        "t_10s_actual": (evs_10s[-1].get("t", 0) - t0) if evs_10s else 0
    }

print("=== HASIL PERHITUNGAN ROI 5 DETIK & 10 DETIK DARI ENTRY BERSAMA WHALE ===\n")
print(f"{'KATEGORI & TOKEN':<20} | {'ENTRY (WHALE)':<14} | {'HARGA 5s':<14} | {'ROI 5 DETIK':<12} | {'HARGA 10s':<14} | {'ROI 10 DETIK':<12}")
print("-" * 98)

rug_res = []
for r in rugpull_tokens:
    res_item = analyze_roi_at_5_10(r["name"], r["mint"], "RUGPULL")
    if res_item:
        rug_res.append(res_item)
        print(f"🔴 {res_item['name']:<17} | ${res_item['p0']:.8f} | ${res_item['p_5s']:.8f} | {res_item['roi_5s']:+10.1f}% | ${res_item['p_10s']:.8f} | {res_item['roi_10s']:+10.1f}%")

print("-" * 98)
win_res = []
for w in winner_tokens:
    res_item = analyze_roi_at_5_10(w["name"], w["mint"], "WINNER")
    if res_item:
        win_res.append(res_item)
        print(f"🟢 {res_item['name']:<17} | ${res_item['p0']:.8f} | ${res_item['p_5s']:.8f} | {res_item['roi_5s']:+10.1f}% | ${res_item['p_10s']:.8f} | {res_item['roi_10s']:+10.1f}%")

print("=" * 98)
if rug_res:
    avg_rug_5 = sum(x["roi_5s"] for x in rug_res) / len(rug_res)
    avg_rug_10 = sum(x["roi_10s"] for x in rug_res) / len(rug_res)
    print(f"RATA-RATA RUGPULL    : ROI di 5s = {avg_rug_5:+6.1f}% | ROI di 10s = {avg_rug_10:+6.1f}%")

if win_res:
    avg_win_5 = sum(x["roi_5s"] for x in win_res) / len(win_res)
    avg_win_10 = sum(x["roi_10s"] for x in win_res) / len(win_res)
    print(f"RATA-RATA WINNER     : ROI di 5s = {avg_win_5:+6.1f}% | ROI di 10s = {avg_win_10:+6.1f}%")

with open("data/roi_5s_10s_results.json", "w") as f:
    json.dump({"rugpull": rug_res, "winner": win_res}, f, indent=2)
