import json
from datetime import datetime, timezone, timedelta

wib = timezone(timedelta(hours=7))

with open("data/dryrun-3scenarios-live.json") as f:
    data = json.load(f)

scenarios_to_check = ["s13_centaur", "s13_alpha", "s13_alpha_1"]
now_ts = int(datetime.now().timestamp() * 1000)
one_hour_ago = now_ts - (3600 * 1000)
t1_str = datetime.fromtimestamp(one_hour_ago/1000, wib).strftime("%H:%M:%S")
t2_str = datetime.fromtimestamp(now_ts/1000, wib).strftime("%H:%M:%S")

print(f"=== LAPORAN 1 JAM TERAKHIR ({t1_str} - {t2_str} WIB) ===")

for sc_k in scenarios_to_check:
    sc = data.get(sc_k, {})
    name = sc.get("name", sc_k)
    cash = sc.get("availableCash", 0)
    pnl = sc.get("realizedPnl", 0)
    wins = sc.get("wins", 0)
    losses = sc.get("losses", 0)
    
    recent_closed = [t for t in sc.get("closedTrades", []) if t.get("closedAt", 0) >= one_hour_ago]
    open_pos = sc.get("openPositions", [])
    recent_events = [e for e in sc.get("recentEvents", []) if e.get("timestamp", 0) >= one_hour_ago]
    
    print(f"\n👉 [{sc_k.upper()}] {name}")
    print(f"   Kas: ${cash:.2f} | Realized PnL: ${pnl:+.2f} | Record: {wins}W / {losses}L")
    print(f"   Posisi Terbuka Saat Ini : {len(open_pos)}")
    print(f"   Closed Trades (1 Jam)   : {len(recent_closed)}")
    print(f"   Recent Events (1 Jam)   : {len(recent_events)}")
    
    if recent_closed:
        print("   • Detail Trades 1 Jam Terakhir:")
        for t in recent_closed:
            t_closed_str = datetime.fromtimestamp(t.get("closedAt", 0)/1000, wib).strftime("%H:%M:%S")
            pnl_val = t.get("realizedPnlUsd")
            inv_val = t.get("totalInvestedUsd")
            ret_val = t.get("totalReturnedUsd")
            roi_val = t.get("roiPct")
            rsn = t.get("exitReason")
            print(f"     [{t_closed_str}] {t.get('symbol')} | Invest: ${inv_val} -> Ret: ${ret_val} | PnL: ${pnl_val:+.2f} ({roi_val}%)")
            print(f"       Alasan Exit: {rsn}")
            
    if recent_events:
        print("   • Detail Event / Gate Action (1 Jam Terakhir):")
        for e in recent_events[:6]:
            act = e.get("action")
            sym = e.get("symbol")
            rsn = e.get("reason")
            twib = e.get("timeWib", "")
            print(f"     [{twib}] {act} {sym} | {rsn}")
