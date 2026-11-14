#!/usr/bin/env python3
"""Compare GMGN poller sniper-rate series across AP paper outcomes and ticker generations."""
from __future__ import annotations

import csv
import hashlib
import json
import statistics
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
POLL = ROOT / "data/research-bundler-timeseries.jsonl"
OUTCOME = ROOT / "data/reports/ap-loss-win-patterns-20261114/loss-win-evidence.json"
WS_ROOT = ROOT / "data/follower-ticks"
WS_EVIDENCE = ROOT / "data/reports/token-tick-ap-analysis-20261114-144810/token-tick-evidence.json"
EVIDENCE_OUT = ROOT / "data/reports/sniper-poller-patterns-20261115/sniper-poller-evidence.json"
CSV_OUT = ROOT / "data/reports/sniper-poller-patterns-20261115/sniper-poller-matched-ticks.csv"
REPORT_OUT = ROOT / "docs/reports/sniper-poller-win-loss-generations-2026-11-15.md"
WIB = timezone(timedelta(hours=7))
GENERATION_GAP_MS = 5 * 60 * 1000


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def wib(ts_ms: int | float | None) -> str | None:
    if ts_ms is None:
        return None
    return datetime.fromtimestamp(float(ts_ms) / 1000, WIB).isoformat(timespec="milliseconds")


def median(values):
    return round(statistics.median(values), 4) if values else None


def fmt_pct(value):
    return "n/a" if value is None else f"{value:.2f}%"


def all_runs(rows):
    rows = sorted(rows, key=lambda r: (r.get("timestamp", 0), r.get("sampleIndex", 0)))
    runs, run, prev_index = [], [], None
    for row in rows:
        index = int(row.get("sampleIndex") or 0)
        if run and (index <= prev_index):
            runs.append(run)
            run = []
        run.append(row)
        prev_index = index
    if run:
        runs.append(run)
    return runs


def sample_value(row):
    value = row.get("snipers")
    return float(value) if value is not None else None


def summarize_mint(mint, rows, outcome, trades):
    runs = all_runs(rows)
    first_run = runs[0] if runs else []
    first_run = sorted(first_run, key=lambda r: r.get("timestamp", 0))
    values = [(r, sample_value(r)) for r in first_run]
    usable = [(r, v) for r, v in values if v is not None]
    by_age = lambda lo, hi: [v for r, v in usable if lo <= float(r.get("ageSeconds", -1)) < hi]
    first60 = by_age(0, 60)
    after30 = by_age(30, 601)
    first_zero = next((int(r.get("ageSeconds", 0)) for r, v in usable if int(r.get("ageSeconds", 0)) >= 4 and v == 0), None)
    first_trade = min(trades, key=lambda t: t.get("openedAt", 0)) if trades else None
    nearest_entry = min(rows, key=lambda r: abs(int(r.get("timestamp", 0)) - int(first_trade["openedAt"]))) if first_trade else None
    entry_delta_ms = int(nearest_entry["timestamp"]) - int(first_trade["openedAt"]) if nearest_entry and first_trade else None
    if nearest_entry and abs(entry_delta_ms) > 3000:
        nearest_entry = None
        entry_delta_ms = None
    last_trade = max(trades, key=lambda t: t.get("closedAt", 0)) if trades else None
    nearest_close = min(rows, key=lambda r: abs(int(r.get("timestamp", 0)) - int(last_trade["closedAt"]))) if last_trade else None
    close_delta_ms = int(nearest_close["timestamp"]) - int(last_trade["closedAt"]) if nearest_close and last_trade else None
    if nearest_close and abs(close_delta_ms) > 3000:
        nearest_close = None
        close_delta_ms = None
    intervals = [int(b["timestamp"]) - int(a["timestamp"]) for a, b in zip(first_run, first_run[1:])]
    counts = Counter(t.get("outcome") for t in trades)
    return {
        "mint": mint,
        "symbol": first_run[0].get("symbol") if first_run else None,
        "paperOutcomeCategory": outcome.get("category") if outcome else "NO_AP_LEDGER",
        "apTradeRows": len(trades),
        "apWins": counts.get("WIN", 0),
        "apLosses": counts.get("LOSS", 0),
        "firstPollWib": wib(first_run[0].get("timestamp")) if first_run else None,
        "firstPollAgeSnipersPct": sample_value(first_run[0]) if first_run else None,
        "firstRunSamples": len(first_run),
        "allPollRuns": len(runs),
        "medianIntervalMsFirstRun": median(intervals),
        "firstZeroAtAgeSecondsAfterAge4": first_zero,
        "first60MedianSnipersPct": median(first60),
        "first60ZeroShare": round(sum(v == 0 for v in first60) / len(first60), 4) if first60 else None,
        "maxSnipersPctAge30To600": max(after30) if after30 else None,
        "anyPositiveAge30To600": any(v > 0 for v in after30),
        "positiveShareFirstRun": round(sum(v > 0 for _, v in usable) / len(usable), 4) if usable else None,
        "snipersAtFirstApEntryPct": sample_value(nearest_entry) if nearest_entry else None,
        "nearestEntryDeltaMs": entry_delta_ms,
        "firstApEntryWib": wib(first_trade.get("openedAt")) if first_trade else None,
        "snipersNearLastApClosePct": sample_value(nearest_close) if nearest_close else None,
        "nearestCloseDeltaMs": close_delta_ms,
        "lastApCloseWib": wib(last_trade.get("closedAt")) if last_trade else None,
        "lanes": sorted({t.get("lane", "") for t in trades}),
        "exitReasons": dict(Counter(t.get("exitReason", "") for t in trades)),
    }


def main():
    required = [POLL, OUTCOME, WS_EVIDENCE]
    for path in required:
        if not path.is_file():
            raise SystemExit(f"required source missing: {path}")
    ws_stat_files = sorted(WS_ROOT.glob("*/*/token-stat.jsonl"))
    manifests = sorted(WS_ROOT.glob("*/manifest.json"))
    source_paths = [*required, *ws_stat_files, *manifests]
    # Read once into immutable in-memory snapshots because the live poller and
    # recorder may append while this analysis is running.
    snapshots = {p: p.read_bytes() for p in source_paths}
    source_hashes_before = {str(p.relative_to(ROOT)): sha256_bytes(snapshots[p]) for p in source_paths}
    analysis_at = datetime.now(WIB).isoformat(timespec="seconds")

    evidence = json.loads(snapshots[OUTCOME].decode("utf-8"))
    outcomes = {x["mint"]: x for x in evidence["mintOutcomes"]}
    trades_by_mint = defaultdict(list)
    for trade in evidence["tradeRows"]:
        trades_by_mint[trade["mint"]].append(trade)

    poll_rows = []
    rows_by_mint = defaultdict(list)
    malformed = 0
    raw_payload_rows = 0
    source_keys = Counter()
    poll_bytes = snapshots[POLL]
    for line in poll_bytes.splitlines():
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            malformed += 1
            continue
        poll_rows.append(row)
        rows_by_mint[row.get("mint", "")].append(row)
        source_keys.update(row.keys())
        raw_payload_rows += int("rawTokenStat" in row)
    if malformed:
        raise SystemExit(f"malformed poller JSONL rows: {malformed}")

    # Inspect actual WebSocket token_stat payloads, not merely the recorder envelope.
    ws_rows = 0
    ws_sniper_keys = Counter()
    ws_mints_with_sniper_key = set()
    ws_raw_keys = Counter()
    for file in ws_stat_files:
        for line in snapshots[file].splitlines():
            try:
                item = json.loads(line)
            except json.JSONDecodeError:
                continue
            ws_rows += 1
            raw = item.get("raw")
            if isinstance(raw, dict):
                ws_raw_keys.update(raw.keys())
                for key in raw:
                    if "sniper" in key.lower():
                        ws_sniper_keys[key] += 1
                        if item.get("mint"):
                            ws_mints_with_sniper_key.add(item["mint"])

    summaries = []
    matched_mints = sorted(set(rows_by_mint) & set(outcomes))
    for mint in matched_mints:
        summaries.append(summarize_mint(mint, rows_by_mint[mint], outcomes[mint], trades_by_mint[mint]))
    summary_by_mint = {x["mint"]: x for x in summaries}

    # Outcome-group stats use one independent mint each; MIXED stays separate.
    groups = {}
    for category in ("WIN", "LOSS", "MIXED"):
        members = [x for x in summaries if x["paperOutcomeCategory"] == category]
        entry_values = [x["snipersAtFirstApEntryPct"] for x in members if x["snipersAtFirstApEntryPct"] is not None]
        first_values = [x["firstPollAgeSnipersPct"] for x in members if x["firstPollAgeSnipersPct"] is not None]
        groups[category] = {
            "uniqueMints": len(members),
            "entryMatchedMints": len(entry_values),
            "nonzeroAtEntry": sum(v > 0 for v in entry_values),
            "firstPoll19_95": sum(v == 19.95 for v in first_values),
            "firstPollZero": sum(v == 0 for v in first_values),
            "positiveAfterAge30": sum(x["anyPositiveAge30To600"] for x in members),
            "medianFirst60SnipersPct": median([x["first60MedianSnipersPct"] for x in members if x["first60MedianSnipersPct"] is not None]),
            "medianFirstRunPositiveShare": median([x["positiveShareFirstRun"] for x in members if x["positiveShareFirstRun"] is not None]),
            "zeroMajorityFirst60": sum(x["first60ZeroShare"] is not None and x["first60ZeroShare"] >= 0.5 for x in members),
        }

    # Consecutive same-symbol generations, split when adjacent first-poll starts are >5 minutes apart.
    symbol_groups = defaultdict(list)
    for mint, rows in rows_by_mint.items():
        first = min(rows, key=lambda r: r.get("timestamp", 0))
        symbol_groups[first.get("symbol", "")].append((int(first["timestamp"]), mint))
    generation_clusters = []
    for symbol, items in symbol_groups.items():
        items.sort()
        cluster = []
        for item in items:
            if cluster and item[0] - cluster[-1][0] > GENERATION_GAP_MS:
                if 2 <= len(cluster) <= 5:
                    generation_clusters.append((symbol, cluster))
                cluster = []
            cluster.append(item)
        if 2 <= len(cluster) <= 5:
            generation_clusters.append((symbol, cluster))
    contrasts = []
    for symbol, cluster in generation_clusters:
        cats = [outcomes.get(m, {}).get("category", "NO_AP_LEDGER") for _, m in cluster]
        if "WIN" in cats and "LOSS" in cats:
            contrasts.append({
                "symbol": symbol,
                "firstPollSpanMinutes": round((cluster[-1][0] - cluster[0][0]) / 60000, 2),
                "maxAdjacentGapMinutes": round(max((b[0] - a[0]) / 60000 for a, b in zip(cluster, cluster[1:])), 2),
                "generations": [
                    {
                        "firstPollWib": wib(ts),
                        "mint": mint,
                        "paperOutcomeCategory": outcomes.get(mint, {}).get("category", "NO_AP_LEDGER"),
                        "wins": outcomes.get(mint, {}).get("wins", 0),
                        "losses": outcomes.get(mint, {}).get("losses", 0),
                        "snipersAtFirstPollPct": summary_by_mint.get(mint, {}).get("firstPollAgeSnipersPct"),
                        "snipersAtApEntryPct": summary_by_mint.get(mint, {}).get("snipersAtFirstApEntryPct"),
                        "maxSnipersPctAge30To600": summary_by_mint.get(mint, {}).get("maxSnipersPctAge30To600"),
                        "firstZeroAgeSecondsAfterAge4": summary_by_mint.get(mint, {}).get("firstZeroAtAgeSecondsAfterAge4"),
                        "firstRunSamples": summary_by_mint.get(mint, {}).get("firstRunSamples"),
                    }
                    for ts, mint in cluster
                ],
            })

    # Export every historical poll tick for ledger-matched mints.
    matched_tick_rows = sum(len(rows_by_mint[mint]) for mint in matched_mints)
    CSV_OUT.parent.mkdir(parents=True, exist_ok=True)
    with CSV_OUT.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=["mint", "symbol", "paperOutcomeCategory", "pollRun", "sampleIndex", "timestamp", "timeWib", "ageSeconds", "snipersPct", "bundlerPct", "holders", "creator"], lineterminator="\n")
        writer.writeheader()
        for mint in matched_mints:
            rows = sorted(rows_by_mint[mint], key=lambda r: (r.get("timestamp", 0), r.get("sampleIndex", 0)))
            run_no, prev_index = 0, None
            for row in rows:
                idx = int(row.get("sampleIndex") or 0)
                if prev_index is None or idx <= prev_index:
                    run_no += 1
                prev_index = idx
                writer.writerow({
                    "mint": mint,
                    "symbol": row.get("symbol"),
                    "paperOutcomeCategory": outcomes[mint].get("category"),
                    "pollRun": run_no,
                    "sampleIndex": row.get("sampleIndex"),
                    "timestamp": row.get("timestamp"),
                    "timeWib": row.get("timeWib"),
                    "ageSeconds": row.get("ageSeconds"),
                    "snipersPct": row.get("snipers"),
                    "bundlerPct": row.get("bundlerPct"),
                    "holders": row.get("holders"),
                    "creator": row.get("creator"),
                })

    all_timestamps = [int(r["timestamp"]) for r in poll_rows if r.get("timestamp") is not None]
    manifest_info = []
    for path in manifests:
        m = json.loads(snapshots[path].decode("utf-8"))
        stats = m.get("stats") or m.get("counters") or {}
        manifest_info.append({"sessionId": path.parent.name, "status": m.get("status"), "stats": stats})
    source_hashes_after = {str(p.relative_to(ROOT)): sha256(p) for p in source_paths}
    changed_after_snapshot = sorted(k for k, v in source_hashes_before.items() if source_hashes_after.get(k) != v)

    evidence_out = {
        "analysis": "GMGN poller sniper-rate vs AP paper outcomes and repeated ticker generations",
        "analysisAtWib": analysis_at,
        "window": {"pollerFirstSampleWib": wib(min(all_timestamps)), "pollerLastSampleWib": wib(max(all_timestamps))},
        "sourceHashesSha256": source_hashes_before,
        "sourceFilesChangedAfterSnapshot": changed_after_snapshot,
        "poller": {
            "path": str(POLL.relative_to(ROOT)),
            "rows": len(poll_rows),
            "uniqueMints": len(rows_by_mint),
            "matchedApMints": len(matched_mints),
            "rowsWithRawTokenStat": raw_payload_rows,
            "normalizedKeys": sorted(source_keys),
            "missedOrMalformedRows": malformed,
            "metricMeaning": "snipers is normalized top70_sniper_hold_rate * 100 (percentage of supply held by GMGN top-70 sniper cohort), not a sniper wallet count",
            "historicalZeroCaveat": "Historical rows omit rawTokenStat; code normalized missing/null top70_sniper_hold_rate to 0, so a recorded zero cannot be distinguished from a provider zero in these rows.",
        },
        "apOutcomes": {
            "tradeRows": len(evidence["tradeRows"]),
            "uniqueMints": len(evidence["mintOutcomes"]),
            "categories": dict(Counter(x["category"] for x in evidence["mintOutcomes"])),
            "definition": "WIN/LOSS/MIXED are aggregate paper AP ledger outcomes per mint; LOSS is not independent proof of an on-chain LP rugpull.",
            "groups": groups,
        },
        "sameSymbolGenerations": {
            "maxAdjacentStartGapMinutes": 5,
            "clustersWithTwoToFiveMints": len(generation_clusters),
            "clustersContainingPureWinAndPureLoss": len(contrasts),
            "contrasts": contrasts,
        },
        "websocketTokenStat": {
            "files": len(ws_stat_files),
            "rows": ws_rows,
            "rawKeysObserved": sorted(ws_raw_keys),
            "sniperNamedRawKeys": dict(ws_sniper_keys),
            "mintsWithSniperNamedKey": len(ws_mints_with_sniper_key),
            "manifests": manifest_info,
            "note": "This is separate from the GMGN HTTP token_stat poller; do not substitute WS price/stat records for the poller sniper metric.",
        },
        "perMintSummaries": summaries,
        "matchedTickCsv": str(CSV_OUT.relative_to(ROOT)),
        "matchedTickRows": matched_tick_rows,
    }
    EVIDENCE_OUT.parent.mkdir(parents=True, exist_ok=True)
    EVIDENCE_OUT.write_text(json.dumps(evidence_out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    lines = [
        "# Pola Snipers Poller: Loss vs Win dan Token dengan Symbol Berulang",
        "",
        f"Analisis snapshot **{analysis_at} WIB**. File sumber dibaca sekali dan di-hash sebagai snapshot; file yang berubah sesudah snapshot dicatat terpisah.",
        "",
        "## Ringkasan",
        f"- Arsip poller: **{len(poll_rows):,} sampel**, **{len(rows_by_mint)} mint**, periode **{wib(min(all_timestamps))} s.d. {wib(max(all_timestamps))}**.",
        f"- File sumber yang berubah setelah snapshot saat analisis: **{len(changed_after_snapshot)}**.",
        f"- Terhubung ke AP paper ledger: **{len(matched_mints)}/{len(evidence['mintOutcomes'])} mint**; ledger berisi {len(evidence['tradeRows'])} trade-row yang diringkas menjadi {dict(Counter(x['category'] for x in evidence['mintOutcomes']))} mint-category.",
        f"- Di antara cohort symbol berulang 2–5 mint dengan jarak antar-monitor maksimum 5 menit, ada **{len(generation_clusters)} cohort**; **{len(contrasts)}** memuat minimal satu mint WIN dan satu mint LOSS.",
        "- **Kesimpulan awal:** pola angka `snipers` tidak memisahkan LOSS dan WIN secara jelas. Banyak mint di kedua kategori mulai pada 19.95%, lalu catatan menjadi 0% dalam beberapa detik; pada AP entry hampir semua sampel tercatat 0%.",
        "",
        "## Perbandingan per mint (bukan per baris lane)",
        "`Snipers` adalah `top70_sniper_hold_rate × 100` (persentase supply yang dipegang cohort top-70 sniper menurut GMGN), bukan hitungan wallet sniper.",
        "",
        "| Hasil ledger AP | Mint | Start poll 19.95% | Entry cocok | Entry >0% | Pernah >0% setelah +30s | Median share sampel >0% (run pertama) |",
        "|---|---:|---:|---:|---:|---:|---:|",
    ]
    for category in ("WIN", "LOSS", "MIXED"):
        s = groups[category]
        lines.append(f"| {category} | {s['uniqueMints']} | {s['firstPoll19_95']} | {s['entryMatchedMints']} | {s['nonzeroAtEntry']} | {s['positiveAfterAge30']} | {fmt_pct(groups[category]['medianFirstRunPositiveShare'] * 100 if groups[category]['medianFirstRunPositiveShare'] is not None else None)} |")
    lines += [
        "",
        "| Hasil AP | Median Snipers +0–60s | Mint zero ≥50% sampel +0–60s |",
        "|---|---:|---:|",
    ]
    for category in ("WIN", "LOSS", "MIXED"):
        s = groups[category]
        lines.append(f"| {category} | {s['medianFirst60SnipersPct']}% | {s['zeroMajorityFirst60']}/{s['uniqueMints']} |")
    lines += [
        "",
        "## Cohort symbol sama (waktu mulai monitoring berurutan, gap antar-start ≤5 menit)",
        "Ticker/symbol yang sama tidak membuktikan deployer atau token lineage yang sama. Hasil di bawah hanya grouping by symbol dan mint berbeda.",
        "",
    ]
    for cohort in sorted(contrasts, key=lambda c: c["generations"][0]["firstPollWib"]):
        ordered = cohort["generations"]
        seq = " → ".join(f"{g['paperOutcomeCategory']}({g['mint'][:7]})" for g in ordered)
        tick = "; ".join(f"{g['mint'][:7]} {fmt_pct(g['snipersAtFirstPollPct'])}→entry {fmt_pct(g['snipersAtApEntryPct'])}" for g in ordered)
        lines.append(f"- **{cohort['symbol']}** — {len(ordered)} mint, rentang {cohort['firstPollSpanMinutes']} menit: {seq}. Snipers awal→entry: {tick}.")
    lines += [
        "",
        "Catatan anomali entry: satu-satunya mint pure-LOSS dengan Snipers >0% di sekitar entry adalah JENSEN (`egPc9t6g7G9fGFTq5hezhXWyoReZxpXAYad7pY5YR1F`) pada 0.01%; seluruh 300 sampel poller-nya juga tercatat 0.01%. Jadi angka positif ini bukan sinyal WIN pada snapshot tersebut.",
        "",
        "Pada kelima cohort ini, nilai sekitar entry tidak membentuk pemisah konsisten antara mint LOSS dan WIN. Sampel Snipers yang sama-sama 0% di entry berarti metrik ini, dalam arsip lama, tidak membantu membedakan hasil pada titik entry.",
        "",
        "## Batas interpretasi",
        "1. Label WIN/LOSS berasal dari hasil **paper AP** yang diagregasi per mint. `LOSS` bukan bukti independen bahwa LP benar-benar ditarik; perlu transaksi/reserve on-chain untuk menyebut rugpull terkonfirmasi.",
        "2. Arsip poller lama menyimpan nilai normalisasi `snipers`, bukan respons API mentah. Karena kode lama mengubah field `top70_sniper_hold_rate` yang null/hilang menjadi 0, angka 0 historis bisa berarti nilai provider 0 **atau** data kosong; sumber lama tidak bisa membedakannya.",
        f"3. Setelah perubahan penyimpanan, `rawTokenStat` tersedia untuk sampel baru, tetapi saat snapshot ini **{raw_payload_rows:,}/{len(poll_rows):,}** baris poller historis memiliki payload mentah.",
        f"4. Arsip WebSocket token-stat terpisah: **{ws_rows:,} record** di {len(ws_stat_files)} file; key raw yang mengandung `sniper`: `{dict(ws_sniper_keys)}`. Sniper rate yang dianalisis di sini berasal dari HTTP GMGN token_stat poller, bukan WebSocket token-stat.",
        "5. Poller berjalan sekitar 2 detik per query dan berhenti setelah jendela terbatas; interval yang hilang bukan bukti Snipers tetap atau nol.",
        "",
        "## File bukti",
        f"- Tick rows untuk seluruh mint yang match AP: **{matched_tick_rows:,} baris**, `{CSV_OUT.relative_to(ROOT)}`.",
        f"- Ringkasan per mint, cohort generasi, statistik coverage, dan SHA-256 sumber: `{EVIDENCE_OUT.relative_to(ROOT)}`.",
        f"- Arsip sumber poller: `{POLL.relative_to(ROOT)}`.",
        "",
    ]
    REPORT_OUT.parent.mkdir(parents=True, exist_ok=True)
    REPORT_OUT.write_text("\n".join(lines), encoding="utf-8")
    print(json.dumps({
        "report": str(REPORT_OUT.relative_to(ROOT)),
        "evidence": str(EVIDENCE_OUT.relative_to(ROOT)),
        "csv": str(CSV_OUT.relative_to(ROOT)),
        "matchedTickRows": matched_tick_rows,
        "pollRows": len(poll_rows),
        "pollMints": len(rows_by_mint),
        "matchedMints": len(matched_mints),
        "outcomeGroups": {k: v["uniqueMints"] for k, v in groups.items()},
        "generationClusters": len(generation_clusters),
        "contrastingClusters": len(contrasts),
        "wsTokenStatRows": ws_rows,
        "wsSniperKeys": dict(ws_sniper_keys),
        "rawRows": raw_payload_rows,
        "sourceSnapshotCaptured": True,
        "sourceFilesChangedAfterSnapshot": len(changed_after_snapshot),
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
