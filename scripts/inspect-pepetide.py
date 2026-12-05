import json
import os
import sys

mint = "CsvsmGM3usM4W7sD9UEa5MEcrAs7yZ9YgsHAHKoNczeg"
print(f"Target mint: {mint} (Pepetide)")

path = "data/dryrun-3scenarios-live.json"
if os.path.exists(path):
    with open(path) as f:
        data = json.load(f)
    print("\n=== PEMERIKSAAN TOKEN PEPETIDE DI SETIAP SKENARIO ===")
    for sc_key, sc_val in data.items():
        closed = [t for t in sc_val.get("closedTrades", []) if t.get("symbol") == "Pepetide" or t.get("mint") == mint]
        open_pos = [p for p in sc_val.get("openPositions", []) if p.get("symbol") == "Pepetide" or p.get("mint") == mint]
        events = [e for e in sc_val.get("recentEvents", []) if e.get("symbol") == "Pepetide" or e.get("mint") == mint]
        if closed or open_pos or events:
            name = sc_val.get("name", sc_key)
            cash = sc_val.get("availableCash", 0)
            pnl = sc_val.get("realizedPnl", 0)
            wins = sc_val.get("wins", 0)
            losses = sc_val.get("losses", 0)
            winrate = sc_val.get("winRate", 0)
            print(f"\n👉 [{sc_key.upper()}] {name}")
            print(f"   Kas: ${cash:.2f} | PnL Total: ${pnl:.2f} | Win/Loss: {wins}W/{losses}L ({winrate:.1f}%)")
            print(f"   Closed Trades: {len(closed)} | Open Pos: {len(open_pos)} | Events: {len(events)}")
            for idx, t in enumerate(closed, 1):
                inv = t.get("totalInvestedUsd")
                ret = t.get("totalReturnedUsd")
                tpnl = t.get("realizedPnlUsd")
                roi = t.get("roiPct")
                entry_cnt = t.get("entryCount")
                exit_rsn = t.get("exitReason")
                opened = t.get("openedAt")
                closed_at = t.get("closedAt")
                dur_s = (closed_at - opened)/1000 if opened and closed_at else 0
                print(f"   • Siklus #{idx}: Invest ${inv} -> Return ${ret} | PnL: ${tpnl} ({roi}%) | Durasi: {dur_s:.1f}s | Exit: {exit_rsn}")
            if events:
                print("   • Event Terkini:")
                for ev in events[:4]:
                    print(f"     [{ev.get('timeWib')}] {ev.get('action')} - Reason: {ev.get('reason')}")
