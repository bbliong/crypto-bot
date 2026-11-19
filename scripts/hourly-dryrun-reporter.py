#!/usr/bin/env python3
import json
import os
import sys
import subprocess
import re
from datetime import datetime, timezone, timedelta

wib = timezone(timedelta(hours=7))

def get_recent_journal_logs(hours=1):
    cmd = [
        "journalctl",
        "--user-unit=crypto-bot-wallet-follower.service",
        f"--since={hours} hours ago",
        "--no-pager"
    ]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, check=True)
        return res.stdout
    except Exception as e:
        return f"Error reading logs: {e}"

def analyze_hourly_data():
    now_dt = datetime.now(wib)
    one_h_ago_dt = now_dt - timedelta(hours=1)
    three_h_ago_dt = now_dt - timedelta(hours=3)

    now_ts = int(now_dt.timestamp() * 1000)
    cutoff_1h = int(one_h_ago_dt.timestamp() * 1000)
    cutoff_3h = int(three_h_ago_dt.timestamp() * 1000)

    # 1. Baca data dryrun state
    state_file = "data/dryrun-3scenarios-live.json"
    scenarios_data = {}
    if os.path.exists(state_file):
        try:
            with open(state_file, "r", encoding="utf-8") as f:
                scenarios_data = json.load(f)
        except Exception as e:
            print(f"Error loading {state_file}: {e}")

    active_keys = [
        "ap_trifecta_allgen_30",
        "ap_trifecta_lategen_30",
        "ap_pattern15s_30",
        "ap_golden_rules_30",
        "ap_lategen_30",
        "ap_lategen_moon_100"
    ]

    # 2. Baca journal log 3 jam terakhir
    logs_3h = get_recent_journal_logs(hours=3)
    logs_1h = get_recent_journal_logs(hours=1)

    # 3. Hitung aktivitas whale dari log
    # Deteksi target buys di log: "Target Whale Masuk <SOL> SOL ($<USD>) di '<SYM>'" atau "Event: BUY <SYM> ($<USD>)"
    pattern_whale_masuk = r"Target Whale Masuk\s+([0-9\.]+)\s+SOL\s+\(\$([0-9\.]+)\)\s+di\s+'([A-Za-z0-9_\-\$]+)'"
    pattern_whale_event = r"Event:\s+BUY\s+([A-Za-z0-9_\-\$]+)\s+\(\$([0-9\.]+)\)"

    masuk_3h = re.findall(pattern_whale_masuk, logs_3h)
    masuk_1h = re.findall(pattern_whale_masuk, logs_1h)

    events_3h = re.findall(pattern_whale_event, logs_3h)
    events_1h = re.findall(pattern_whale_event, logs_1h)

    # Unique tokens bought by whale (from both patterns)
    new_pools_3h = set([m[2] for m in masuk_3h])
    new_pools_1h = set([m[2] for m in masuk_1h])

    traded_symbols_3h = sorted(list(set([e[0] for e in events_3h])))
    traded_symbols_1h = sorted(list(set([e[0] for e in events_1h])))

    # 4. Deteksi rejections & entries di log 1 jam
    rejections_1h = []
    for line in logs_1h.splitlines():
        if "REJECT" in line:
            rejections_1h.append(line.strip())

    # 5. Cek trades di 6 skenario aktif
    trades_1h = []
    trades_3h = []
    open_positions_all = []

    scenario_summaries = {}
    for key in active_keys:
        sc = scenarios_data.get(key, {})
        name = sc.get("name", key)
        pnl = sc.get("realizedPnl", 0.0)
        wins = sc.get("wins", 0)
        losses = sc.get("losses", 0)
        closed = sc.get("closedTrades", [])
        opens = sc.get("openPositions", [])

        c_1h = [t for t in closed if t.get("closedAt", 0) >= cutoff_1h]
        c_3h = [t for t in closed if t.get("closedAt", 0) >= cutoff_3h]

        trades_1h.extend(c_1h)
        trades_3h.extend(c_3h)

        for p in opens:
            open_positions_all.append({"scenario": name, "mint": p.get("mint"), "symbol": p.get("symbol"), "cost": p.get("costBasisUsd")})

        scenario_summaries[key] = {
            "name": name,
            "cash": sc.get("availableCash", 40.0),
            "realizedPnl": pnl,
            "wins": wins,
            "losses": losses,
            "closed_1h": len(c_1h),
            "closed_3h": len(c_3h),
            "open_count": len(opens)
        }

    # 6. Status evaluasi 3 jam
    alert_3h_stagnant = False
    if len(new_pools_3h) >= 3 and len(trades_3h) == 0 and len(open_positions_all) == 0:
        alert_3h_stagnant = True

    # 7. Format output report
    t_start_1h = one_h_ago_dt.strftime("%H:%M:%S")
    t_now = now_dt.strftime("%H:%M:%S")
    t_start_3h = three_h_ago_dt.strftime("%H:%M:%S")

    report = []
    report.append(f"================================================================================")
    report.append(f"📊 LAPORAN HOURLY MONITORING FOLLOWER ({t_start_1h} - {t_now} WIB | {now_dt.strftime('%d-%m-%Y')})")
    report.append(f"================================================================================")
    report.append(f"• Target Followed : 3azG8rmtPnNUz77a6UqBKt1ykpk3JQpLLNTaoXW31b34")
    report.append(f"• Pool Baru Dimasuki Whale (1 Jam) : {len(new_pools_1h)} pool ({', '.join(new_pools_1h) if new_pools_1h else 'Belum ada pool baru'})")
    report.append(f"• Token Aktif Diperdagangkan (1 Jam) : {', '.join(traded_symbols_1h) if traded_symbols_1h else 'Tidak ada'}")
    report.append(f"• Pool Baru Dimasuki Whale (3 Jam) : {len(new_pools_3h)} pool ({', '.join(new_pools_3h) if new_pools_3h else 'Belum ada pool baru'})")
    report.append(f"• Total Posisi Open Saat Ini        : {len(open_positions_all)} posisi")

    if open_positions_all:
        report.append("\n  [Open Positions]:")
        for p in open_positions_all:
            report.append(f"   - {p['scenario']}: {p['symbol']} ({p['mint'][:8]}...) | Modal: ${p['cost']:.2f}")

    report.append("\n--- KINERJA 6 SKENARIO UTAMA ---")
    for key, s in scenario_summaries.items():
        wr = (s['wins'] / (s['wins'] + s['losses']) * 100) if (s['wins'] + s['losses']) > 0 else 0
        report.append(f"• {s['name'][:35]:<35} | Kas: ${s['cash']:.2f} | PnL: ${s['realizedPnl']:+.2f} | {s['wins']}W/{s['losses']}L ({wr:.0f}%) | 1h Closed: {s['closed_1h']} | Open: {s['open_count']}")

    if trades_1h:
        report.append("\n--- TRADES SELESAI (1 JAM TERAKHIR) ---")
        for t in trades_1h:
            t_closed_str = datetime.fromtimestamp(t.get("closedAt", 0) / 1000, wib).strftime("%H:%M:%S")
            pnl_val = t.get("realizedPnlUsd", 0.0)
            roi_val = t.get("roiPct", 0.0)
            report.append(f"• [{t_closed_str}] {t.get('symbol')} | PnL: ${pnl_val:+.2f} ({roi_val:+.1f}%) | Reason: {t.get('exitReason')}")

    if rejections_1h:
        report.append(f"\n--- FILTER/REJECTIONS LOGGED (1 JAM TERAKHIR, {len(rejections_1h)} events) ---")
        # Tampilkan maksimal 5 sample rejection unik
        seen_rej = set()
        for r in rejections_1h:
            # Ambil bagian ringkas dari reject log
            clean_r = r.split("node[")[1].split("]: ")[1] if "node[" in r and "]: " in r else r
            if clean_r not in seen_rej:
                seen_rej.add(clean_r)
                report.append(f"  🛡️ {clean_r}")
            if len(seen_rej) >= 5:
                break

    report.append("\n" + "=" * 80)
    report.append(f"🔍 STATUS EVALUASI 3 JAM ({t_start_3h} - {t_now} WIB):")
    if alert_3h_stagnant:
        report.append(f"⚠️ PERINGATAN 3 JAM STAGNAN:")
        report.append(f"   Whale aktif masuk di {len(new_pools_3h)} token baru dalam 3 jam terakhir, TETAPI 0 token masuk ke 6 skenario!")
        report.append(f"   Rekomendasi Tindakan: ANALISIS LOG ALASAN REJECT & BUAT SKENARIO BARU/TUNING.")
    else:
        report.append(f"✅ Normal: Whale {len(new_pools_3h)} pool baru | Trades/Open posisi: {len(trades_3h) + len(open_positions_all)} token aktif.")
    report.append("=" * 80)

    report_text = "\n".join(report)
    print(report_text)

    # Simpan ke file log history
    os.makedirs("data/hourly_reports", exist_ok=True)
    report_filename = f"data/hourly_reports/report_{now_dt.strftime('%Y%m%d_%H00')}.txt"
    with open(report_filename, "w", encoding="utf-8") as f:
        f.write(report_text)

    return {
        "report_text": report_text,
        "alert_3h_stagnant": alert_3h_stagnant,
        "whale_tokens_3h": len(new_pools_3h),
        "trades_3h": len(trades_3h),
        "open_count": len(open_positions_all)
    }

if __name__ == "__main__":
    analyze_hourly_data()
