#!/usr/bin/env python3
"""Descriptive AP-family loss-vs-win audit from pinned snapshots.

No strategy parameters are changed; monitor quotes are telemetry, not fills.
"""
from __future__ import annotations
import collections
import datetime as dt
import hashlib
import json
import math
import pathlib
import re
import statistics

ROOT = pathlib.Path(__file__).resolve().parents[1]
DRYRUN = ROOT / "data/reports/ap-parameter-sweep-20261114-152219/inputs/dryrun-3scenarios-live.json"
QUOTES = ROOT / "data/reports/ap-parameter-sweep-20261114-152219/inputs/ap-paper-quotes.jsonl"
TICKS = ROOT / "data/reports/token-tick-ap-analysis-20261114-144810/token-tick-evidence.json"
EXPECTED = {
    "dryrun": "387169b762f6d1c3d8ccd4935a5d3de08d85e757bc792c3bc2ae54eded0e57d8",
    "quotes": "caf91370105d3d8a3b18432134b856886df6599a3382c667326c0cb366547c3a",
}
OUT = ROOT / "data/reports/ap-loss-win-patterns-20261114"
REPORT = ROOT / "docs/reports/AP-loss-vs-win-patterns-2026-11-14.md"
WIB = dt.timezone(dt.timedelta(hours=7))


def sha(path: pathlib.Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def outcome(pnl: float) -> str:
    return "WIN" if pnl > 1e-9 else "LOSS" if pnl < -1e-9 else "BEP"


def qtile(values: list[float], q: float) -> float | None:
    if not values:
        return None
    values = sorted(values)
    i = (len(values) - 1) * q
    lo, hi = math.floor(i), math.ceil(i)
    return values[lo] if lo == hi else values[lo] * (hi - i) + values[hi] * (i - lo)


def fmt(x, digits=2):
    return "—" if x is None else f"{x:,.{digits}f}"


def local(ms: int | None) -> str | None:
    if not isinstance(ms, (int, float)):
        return None
    return dt.datetime.fromtimestamp(ms / 1000, WIB).isoformat(timespec="seconds")


def main() -> None:
    hashes = {"dryrun": sha(DRYRUN), "quotes": sha(QUOTES), "ticks": sha(TICKS)}
    for key, expected in EXPECTED.items():
        if hashes[key] != expected:
            raise SystemExit(f"ABORT: {key} snapshot hash mismatch {hashes[key]} != {expected}")

    lane_src = (ROOT / "src/ap-lanes.ts").read_text()
    lane_map = {scenario_id: (key, label) for key, scenario_id, label in
                re.findall(r"\{key:'(s14[^']*)',id:'([^']+)',label:'([^']+)'", lane_src)}
    data = json.loads(DRYRUN.read_text())
    trades: list[dict] = []
    for key, state in data.items():
        if not key.startswith("s14"):
            continue
        lane_id = state.get("id")
        lane = lane_map.get(lane_id, (key, key))[1]
        for t in state.get("closedTrades", []):
            pnl = float(t.get("realizedPnlUsd") or 0)
            opened, closed = int(t["openedAt"]), int(t["closedAt"])
            trades.append({
                "scenario": key, "lane": lane, "mint": t.get("mint"), "symbol": t.get("symbol"),
                "outcome": outcome(pnl), "pnlUsd": pnl, "roiPct": float(t.get("roiPct") or 0),
                "openedAt": opened, "closedAt": closed,
                "openedAtWib": local(opened), "closedAtWib": local(closed),
                "durationSec": max(0, (closed - opened) / 1000),
                "totalInvestedUsd": float(t.get("totalInvestedUsd") or 0),
                "cashOutlayUsd": float(t.get("cashOutlayUsd") or 0),
                "totalReturnedUsd": float(t.get("totalReturnedUsd") or 0),
                "exitReason": t.get("exitReason"), "provenance": t.get("provenance"),
                "monitorSuccess": 0, "monitorUnavailable": 0,
                "monitorSelected": 0, "errorCounts": {},
            })
    if len(trades) != 516 or len({t["scenario"] for t in trades}) != 15:
        raise SystemExit(f"ABORT: unexpected AP snapshot shape rows={len(trades)} lanes={len({t['scenario'] for t in trades})}")

    # Join monitor events to exactly one AP lane+mint closed window. Do not join
    # on ticker/symbol; do not count an event outside the position's lifetime.
    by_lane_mint: dict[tuple[str, str], list[dict]] = collections.defaultdict(list)
    for t in trades:
        lane_id = next((sid for sid, val in lane_map.items() if val[0] == t["scenario"]), None)
        if lane_id and t.get("mint"):
            by_lane_mint[(lane_id, t["mint"])].append(t)
    quote_types = collections.Counter()
    global_errors = collections.Counter()
    quote_mints = collections.defaultdict(set)
    ambiguous_quote_events = 0
    unmatched_monitor_events = 0
    with QUOTES.open() as f:
        for line in f:
            r = json.loads(line)
            typ = r.get("type")
            quote_types[typ] += 1
            ticket = r.get("ticket") or {}
            mint, lane_id = ticket.get("mint"), ticket.get("lane")
            if mint:
                quote_mints[typ].add(mint)
            if typ not in ("AP_MONITOR_QUOTE", "AP_MONITOR_UNAVAILABLE"):
                continue
            at = ticket.get("requestedAt")
            if not isinstance(at, (int, float)) or not isinstance(lane_id, str) or not isinstance(mint, str):
                unmatched_monitor_events += 1
                continue
            candidates = [t for t in by_lane_mint.get((lane_id, mint), [])
                          if t["openedAt"] <= at <= t["closedAt"]]
            if len(candidates) != 1:
                if len(candidates) > 1:
                    ambiguous_quote_events += 1
                else:
                    unmatched_monitor_events += 1
                continue
            t = candidates[0]
            if typ == "AP_MONITOR_QUOTE":
                t["monitorSuccess"] += 1
                t["monitorSelected"] += int(bool(r.get("selected")))
            else:
                t["monitorUnavailable"] += 1
                err = str(r.get("error") or "UNKNOWN")
                t["errorCounts"][err] = t["errorCounts"].get(err, 0) + 1
                global_errors[err] += 1

    by_mint: dict[str, list[dict]] = collections.defaultdict(list)
    for t in trades:
        by_mint[t["mint"]].append(t)
    mint_rows = []
    for mint, rows in by_mint.items():
        outcomes = {r["outcome"] for r in rows}
        category = "MIXED" if "WIN" in outcomes and "LOSS" in outcomes else next(iter(outcomes))
        wins = sum(r["outcome"] == "WIN" for r in rows)
        losses = sum(r["outcome"] == "LOSS" for r in rows)
        mint_rows.append({
            "mint": mint, "symbol": rows[0].get("symbol"), "category": category,
            "wins": wins, "losses": losses, "tradeRows": len(rows),
            "lanes": sorted(r["scenario"] for r in rows),
            "lossReasons": dict(collections.Counter(r["exitReason"] for r in rows if r["outcome"] == "LOSS")),
        })
    mint_rows.sort(key=lambda r: (-r["losses"], r["symbol"] or "", r["mint"]))

    groups = {}
    for label in ("WIN", "LOSS"):
        rows = [t for t in trades if t["outcome"] == label]
        durations = [t["durationSec"] for t in rows]
        quotes = [t["monitorSuccess"] for t in rows]
        unavailable = [t["monitorUnavailable"] for t in rows]
        denom = [t for t in rows if t["monitorSuccess"] + t["monitorUnavailable"]]
        affected_unavailable = [t["monitorUnavailable"] for t in rows if t["monitorUnavailable"] > 0]
        outcome_errors = collections.Counter()
        for row in rows:
            outcome_errors.update(row["errorCounts"])
        groups[label] = {
            "tradeRows": len(rows), "uniqueMints": len({t["mint"] for t in rows}),
            "totalPnlUsd": sum(t["pnlUsd"] for t in rows),
            "meanPnlUsd": statistics.mean(t["pnlUsd"] for t in rows),
            "medianPnlUsd": statistics.median(t["pnlUsd"] for t in rows),
            "meanRoiPct": statistics.mean(t["roiPct"] for t in rows),
            "medianRoiPct": statistics.median(t["roiPct"] for t in rows),
            "meanDurationSec": statistics.mean(durations), "medianDurationSec": statistics.median(durations),
            "p25DurationSec": qtile(durations, .25), "p75DurationSec": qtile(durations, .75),
            "rowsWithMonitorSuccess": sum(t["monitorSuccess"] > 0 for t in rows),
            "rowsWithUnavailable": sum(t["monitorUnavailable"] > 0 for t in rows),
            "rowsWithAnyMonitor": len(denom),
            "totalMonitorSuccessEvents": sum(quotes),
            "totalUnavailableEvents": sum(unavailable),
            "meanMonitorSuccessEvents": statistics.mean(quotes),
            "medianMonitorSuccessEvents": statistics.median(quotes),
            "meanUnavailableEvents": statistics.mean(unavailable),
            "medianUnavailableEvents": statistics.median(unavailable),
            "meanUnavailableEventsWhenAffected": statistics.mean(affected_unavailable) if affected_unavailable else None,
            "medianUnavailableEventsWhenAffected": statistics.median(affected_unavailable) if affected_unavailable else None,
            "monitorErrorCounts": dict(outcome_errors.most_common(25)),
            "meanUnavailableShareWhenObserved": statistics.mean(
                t["monitorUnavailable"] / (t["monitorUnavailable"] + t["monitorSuccess"])
                for t in denom
            ) if denom else None,
            "exitReasons": dict(collections.Counter(t["exitReason"] for t in rows)),
            "littlePoolHitRows": sum(any("little pool hit" in e.lower() for e in t["errorCounts"]) for t in rows),
            "fullMinus100Rows": sum(t["roiPct"] <= -99.999 for t in rows),
        }

    lane_groups = []
    for key in sorted({t["scenario"] for t in trades}):
        rows = [t for t in trades if t["scenario"] == key]
        lane_groups.append({"scenario": key, "label": rows[0]["lane"], "closed": len(rows),
                            "wins": sum(t["outcome"] == "WIN" for t in rows),
                            "losses": sum(t["outcome"] == "LOSS" for t in rows),
                            "pnlUsd": sum(t["pnlUsd"] for t in rows)})

    ticks = json.loads(TICKS.read_text())
    tick_trades = ticks.get("trades", [])
    matched = [t for t in tick_trades if t.get("tokenActivityRows", 0) or t.get("tokenStatRows", 0)]
    tick_outcomes = ticks.get("perOutcomeTickMetrics", {})
    category_counts = dict(collections.Counter(r["category"] for r in mint_rows))
    loss_mints = [r for r in mint_rows if r["losses"]]
    evidence = {
        "analysis": "descriptive_backtest_loss_vs_win",
        "createdAtWib": dt.datetime.now(WIB).isoformat(timespec="seconds"),
        "sourceHashes": hashes,
        "dryrunSnapshotExpectedHash": EXPECTED["dryrun"],
        "quoteLogExpectedHash": EXPECTED["quotes"],
        "tickEvidenceSourceStateSha256": ticks.get("sourceStateSha256"),
        "tickEvidenceSnapshotAt": ticks.get("snapshotAt"),
        "tradeRows": trades,
        "mintOutcomes": mint_rows,
        "lossMints": loss_mints,
        "overall": {
            "tradeRows": len(trades), "lanes": len({t["scenario"] for t in trades}),
            "uniqueMints": len(by_mint), "rowOutcomes": dict(collections.Counter(t["outcome"] for t in trades)),
            "mintCategories": category_counts,
            "mintsWithAnyLoss": len(loss_mints), "quotesByType": dict(quote_types),
            "uniqueQuoteMintsByType": {k: len(v) for k, v in quote_mints.items()},
            "monitorEventsUnmatched": unmatched_monitor_events,
            "monitorEventsAmbiguous": ambiguous_quote_events,
            "monitorErrorCounts": dict(global_errors.most_common(25)),
        },
        "outcomeGroups": groups,
        "laneGroups": lane_groups,
        "websocketSubset": {
            "warning": "Separate older source snapshot; do not merge its denominator with the 516-row ledger.",
            "sourceStateSha256": ticks.get("sourceStateSha256"),
            "snapshotAt": ticks.get("snapshotAt"),
            "captureSession": ticks.get("captureSession"),
            "sourceTradeRows": ticks.get("totalTradeRows"),
            "distinctApMints": ticks.get("distinctApMints"),
            "mintsWithTicks": ticks.get("distinctMintsWithCapturedTokenTicks"),
            "matchedTickWindows": ticks.get("matchedTradeWindows"),
            "uniqueTicksWithinWindows": ticks.get("uniqueCapturedTickRowsWithinAnyTradeWindow"),
            "manifestStatus": (ticks.get("captureSession") or {}).get("manifestStatus"),
            "manifestStats": (ticks.get("captureSession") or {}).get("manifestStats"),
            "matchedWindowsFromTradeRows": len(matched),
            "outcomeMetrics": tick_outcomes,
            "qualityNotes": ticks.get("qualityNotes"),
        },
    }
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "loss-win-evidence.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + "\n")

    lines = [
        "# AP family — pola token LOSS vs WIN",
        "",
        "**Snapshot ledger:** 14 Nov 2026, immutable AP input; scope seluruh 15 lane `s14*`.",
        "**Metode:** outcome historis AP + bounded join quote monitor dalam `[openedAt, closedAt]`; ini audit deskriptif, bukan klaim predictive/causal dan bukan live test.",
        "",
        "## Ringkasan denominator",
        f"- **{len(trades)} trade-row** di 15 lane dan **{len(by_mint)} mint unik**.",
        f"- Outcome baris: **{groups['WIN']['tradeRows']} WIN / {groups['LOSS']['tradeRows']} LOSS**; PnL row-sum WIN **${groups['WIN']['totalPnlUsd']:.2f}**, LOSS **${groups['LOSS']['totalPnlUsd']:.2f}**.",
        f"- Mint dengan setidaknya satu LOSS: **{len(loss_mints)}**; kategori mint: `{category_counts}`. **{category_counts.get('MIXED', 0)} mint punya hasil campuran antar-lane**, jadi 516 baris bukan 516 token independen.",
        f"- Dari LOSS, **{groups['LOSS']['fullMinus100Rows']}/{groups['LOSS']['tradeRows']}** trade-row mencapai ROI ≤ -99.999%; median ROI WIN {fmt(groups['WIN']['medianRoiPct'])}% vs LOSS {fmt(groups['LOSS']['medianRoiPct'])}%, median durasi WIN {fmt(groups['WIN']['medianDurationSec'])}s vs LOSS {fmt(groups['LOSS']['medianDurationSec'])}s.",
        "",
        "## Kesamaan/perbedaan yang terukur",
        f"- Quote monitor bounded-join: WIN {groups['WIN']['rowsWithAnyMonitor']}/{groups['WIN']['tradeRows']} trade-row punya event monitor; LOSS {groups['LOSS']['rowsWithAnyMonitor']}/{groups['LOSS']['tradeRows']}.",
        f"- Baris dengan minimal satu error `little pool hit`: WIN {groups['WIN']['littlePoolHitRows']}/{groups['WIN']['tradeRows']}; LOSS {groups['LOSS']['littlePoolHitRows']}/{groups['LOSS']['tradeRows']}. Error quote tidak membuktikan rugpull on-chain.",
        f"- Event unavailable: WIN {groups['WIN']['totalUnavailableEvents']} total pada {groups['WIN']['rowsWithUnavailable']} baris; LOSS {groups['LOSS']['totalUnavailableEvents']} total pada {groups['LOSS']['rowsWithUnavailable']} baris. Median unavailable di baris terdampak: WIN {fmt(groups['WIN']['medianUnavailableEventsWhenAffected'], 0)}, LOSS {fmt(groups['LOSS']['medianUnavailableEventsWhenAffected'], 0)}.",
        f"- Error terbanyak WIN: `{collections.Counter(groups['WIN']['monitorErrorCounts']).most_common(3)}`; LOSS: `{collections.Counter(groups['LOSS']['monitorErrorCounts']).most_common(3)}`.",
        f"- Rata-rata sukses quote monitor per baris: WIN {fmt(groups['WIN']['meanMonitorSuccessEvents'])}, LOSS {fmt(groups['LOSS']['meanMonitorSuccessEvents'])}; total sukses WIN {groups['WIN']['totalMonitorSuccessEvents']}, LOSS {groups['LOSS']['totalMonitorSuccessEvents']}.",
        f"- Exit alasan terbanyak WIN: `{collections.Counter(groups['WIN']['exitReasons']).most_common(5)}`.",
        f"- Exit alasan terbanyak LOSS: `{collections.Counter(groups['LOSS']['exitReasons']).most_common(5)}`.",
        "",
        "## Semua mint yang pernah mengalami LOSS",
        "| Symbol | Mint | Loss rows | Win rows | Lane terdampak LOSS |",
        "|---|---|---:|---:|---|",
    ]
    for m in loss_mints:
        prefix = m["mint"][:6] + "…" + m["mint"][-4:]
        loss_lanes = [x["scenario"] for x in trades if x["mint"] == m["mint"] and x["outcome"] == "LOSS"]
        lines.append(f"| {m.get('symbol') or '—'} | `{prefix}` | {m['losses']} | {m['wins']} | {', '.join(loss_lanes)} |")
    lines += [
        "",
        "## Per-lane check",
        "| Lane | Closed | Win | Loss | PnL row-sum |",
        "|---|---:|---:|---:|---:|",
    ]
    for lane in lane_groups:
        lines.append(f"| {lane['label']} (`{lane['scenario']}`) | {lane['closed']} | {lane['wins']} | {lane['losses']} | ${lane['pnlUsd']:.2f} |")
    lines += [
        "",
        "## WebSocket pattern — subset only",
        f"- Tick evidence berasal dari **snapshot berbeda** (`sourceStateSha256={ticks.get('sourceStateSha256')}`), bukan ledger 516-row di atas.",
        f"- Pada snapshot tick tersebut: {ticks.get('totalTradeRows')} trade-row, {ticks.get('distinctApMints')} mint, {ticks.get('matchedTradeWindows')} matched windows, {ticks.get('uniqueCapturedTickRowsWithinAnyTradeWindow')} tick unik di window; capture `{(ticks.get('captureSession') or {}).get('manifestStatus')}`.",
        f"- Matched-window metrics WIN: `{tick_outcomes.get('WIN')}`.",
        f"- Matched-window metrics LOSS: `{tick_outcomes.get('LOSS')}`.",
        "- Arah temuan pada subset: LOSS punya price-event tail jauh lebih buruk; WIN menunjukkan ekspansi harga lebih kuat. Jumlah BUY/SELL lebih besar pada WIN, tetapi ukuran sampel dan coverage tidak cukup untuk menjadikannya gate prediktif. `token_activity.pu` adalah harga event; bukan quote/fill AMM.",
        "",
        "## Batas interpretasi",
        "- Lane AP mereplay mint yang sama; bandingkan row-level hanya secara deskriptif dan laporkan mint-level kategori campuran.",
        "- Quote monitor adalah route quote yang tidak dipilih sebagai eksekusi; unavailable error seperti `little pool hit` menunjukkan provider tak memberi route, bukan bukti penyebab on-chain.",
        "- Capture WebSocket INCOMPLETE dan tidak mencakup semua mint/window. Mint tanpa tick tidak dianggap tidak bergerak.",
        "- PnL row-sum lintas lane bukan modal/portfolio PnL independen. Jangan menjumlahkan varian sebagai eksperimen independen.",
        "- Raw evidence lengkap per baris dan source hashes: `data/reports/ap-loss-win-patterns-20261114/loss-win-evidence.json`.",
        "",
    ]
    REPORT.parent.mkdir(parents=True, exist_ok=True)
    REPORT.write_text("\n".join(lines))
    print(json.dumps({"report": str(REPORT), "evidence": str(OUT / 'loss-win-evidence.json'),
                      "hashes": hashes, "overall": evidence["overall"],
                      "groups": {k: {x: v for x, v in val.items() if x in ('tradeRows','totalPnlUsd','medianDurationSec','medianRoiPct','rowsWithAnyMonitor','littlePoolHitRows','meanMonitorSuccessEvents','meanUnavailableEvents')}
                                 for k,val in groups.items()},
                      "websocketSubset": evidence["websocketSubset"]}, ensure_ascii=False))

if __name__ == "__main__":
    main()
