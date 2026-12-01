#!/usr/bin/env python3
"""Replay an additional whale/lead exit, preserving recorded TP/SL/timeouts.

Only AMM snapshots requested after observed signal receipt are eligible. Cached
WebSocket prices and pre-signal prices are never counterfactual execution prices.
This estimates historical paper returns, not executable historical fills.
"""
import argparse
import collections
import csv
import datetime
import json
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("audit_dir", type=Path)
args = parser.parse_args()
root = args.audit_dir
audit = json.loads((root / "lead-whale-audit.json").read_text())
prices = json.loads((root / "paper-price-snapshot.json").read_text())
signals = json.loads((root / "observed-whale-signals.json").read_text())
trades = prices["trades"]
assert len(trades) == 42 and all(t["laneId"] == "lane5" and t["dryRun"] for t in trades)
zone = datetime.timezone(datetime.timedelta(hours=7))


def wib(ms):
    return datetime.datetime.fromtimestamp(ms / 1000, zone).isoformat(timespec="milliseconds")


def outcome(pnl):
    return "RUG" if pnl <= -99 else "WIN" if pnl > 0 else "LOSS" if pnl < 0 else "FLAT"


def active_signals(trade, threshold):
    events = audit["tokens"][trade["mint"]]["events"]
    result = []
    for event in events:
        if (event["action"] != "SELL" or event["multipleMints"]
                or event["solAmount"] < threshold or event["role"] not in ["WHALE", "LEAD"]):
            continue
        # Sale logs exist only while positions were open. Require an observed
        # receipt timestamp instead of assuming blockTime is the detection time.
        matched = [s for s in signals if s["mint"] == trade["mint"]
                   and s["signature"] == event["signature"]]
        if not matched:
            assert not (trade["entryTime"] <= event["timeMs"] < trade["exitTime"]), (
                "An in-position sale has no observed receipt timestamp", trade["mint"], event["signature"])
            continue
        assert len(matched) == 1
        receipt = matched[0]["receivedAtMs"]
        if trade["entryTime"] <= receipt < trade["exitTime"]:
            result.append(event | {"receivedAtMs": receipt})
    return sorted(result, key=lambda e: (e["receivedAtMs"], e["slot"]))


def replay(threshold, delay_ms):
    rows = []
    for trade in trades:
        old = trade["pnlPercent"]
        row = {"mint": trade["mint"], "symbol": trade["symbol"],
               "old_outcome": outcome(old), "old_pnl_pct": old,
               "stake_usd": trade["stakeUsd"], "entry_wib": wib(trade["entryTime"]),
               "original_exit_wib": wib(trade["exitTime"]),
               "original_exit_reason": trade["exitReason"],
               "threshold_sol": threshold, "added_delay_ms": delay_ms,
               "signal_wib": None, "signal_sol": None, "signal_signature": None,
               "signal_role": None, "estimated_exit_wib": wib(trade["exitTime"]),
               "estimated_pnl_pct": old, "result_source": "ORIGINAL_NO_ACTIVE_SIGNAL",
               "sample_start_after_signal_seconds": None,
               "original_exit_after_signal_seconds": None}
        events = active_signals(trade, threshold)
        if events:
            signal = events[0]
            receipt = signal["receivedAtMs"]
            target = receipt + delay_ms
            row.update(signal_wib=wib(receipt), signal_sol=signal["solAmount"],
                       signal_signature=signal["signature"], signal_role=signal["role"],
                       original_exit_after_signal_seconds=(trade["exitTime"] - receipt) / 1000)
            candidates = [p for p in trade["priceSnapshots"]
                          if p["source"] == "AMM" and p["priceUsd"] > 0
                          and target <= trade["entryTime"] + p["sec"] * 1000 < trade["exitTime"]]
            if candidates:
                sample = min(candidates, key=lambda p: p["sec"])
                sample_start = trade["entryTime"] + sample["sec"] * 1000
                assert sample_start >= receipt + delay_ms
                row.update(estimated_exit_wib=wib(sample_start),
                           estimated_pnl_pct=(sample["priceUsd"] / trade["entryPriceUsd"] - 1) * 100,
                           result_source="POST_SIGNAL_AMM_QUOTE_ESTIMATE",
                           sample_start_after_signal_seconds=(sample_start - receipt) / 1000)
            else:
                # The original exit won the race, or recording ended before a
                # fresh quote was available. Never invent a saved price here.
                row["result_source"] = "ORIGINAL_NO_EARLIER_POST_SIGNAL_QUOTE"
        row["new_outcome"] = outcome(row["estimated_pnl_pct"])
        row["estimated_pnl_usd"] = row["stake_usd"] * row["estimated_pnl_pct"] / 100
        row["delta_pnl_percentage_points"] = row["estimated_pnl_pct"] - old
        rows.append(row)
    rows.sort(key=lambda r: r["entry_wib"])
    old_usd = sum(r["stake_usd"] * r["old_pnl_pct"] / 100 for r in rows)
    new_usd = sum(r["estimated_pnl_usd"] for r in rows)
    cohorts = {}
    for category in ["WIN", "LOSS", "RUG"]:
        group = [r for r in rows if r["old_outcome"] == category]
        cohorts[category] = {"count": len(group),
                             "old_mean_pnl_pct": sum(r["old_pnl_pct"] for r in group) / len(group),
                             "new_mean_pnl_pct": sum(r["estimated_pnl_pct"] for r in group) / len(group),
                             "new_outcomes": dict(collections.Counter(r["new_outcome"] for r in group))}
    summary = {"threshold_sol": threshold, "added_delay_ms": delay_ms, "trades": len(rows),
               "old_outcomes": dict(collections.Counter(r["old_outcome"] for r in rows)),
               "new_outcomes": dict(collections.Counter(r["new_outcome"] for r in rows)),
               "active_signals": sum(r["signal_signature"] is not None for r in rows),
               "changed_exits": sum(r["result_source"] == "POST_SIGNAL_AMM_QUOTE_ESTIMATE" for r in rows),
               "unchanged_despite_signal": sum(r["result_source"] == "ORIGINAL_NO_EARLIER_POST_SIGNAL_QUOTE" for r in rows),
               "old_pnl_usd_unrounded": old_usd, "estimated_pnl_usd": new_usd,
               "total_entry_stakes_usd": sum(r["stake_usd"] for r in rows),
               "old_mean_return_pct": sum(r["old_pnl_pct"] for r in rows) / len(rows),
               "estimated_mean_return_pct": sum(r["estimated_pnl_pct"] for r in rows) / len(rows),
               "cohorts": cohorts}
    return rows, summary


primary_rows, primary_summary = replay(10, 0)
sensitivity = [replay(threshold, delay)[1]
               for threshold in [5, 10, 20] for delay in [0, 1000, 2000]]
with (root / "paper-whale-exit-simulation.csv").open("w", newline="") as stream:
    writer = csv.DictWriter(stream, fieldnames=list(primary_rows[0]), lineterminator="\n")
    writer.writeheader()
    writer.writerows(primary_rows)
report = {"start_wib": audit["startWib"], "end_wib": audit["endWib"],
          "rule": "Additional exit on first observed single sale >=10 SOL by the tracked whale or lead after entry; retain original TP/SL/timeout if earlier or no signal.",
          "method": [
              "Use observed WebSocket receipt times matched to on-chain signatures.",
              "Use only positive AMM sell-quote snapshots requested after the signal plus optional delay, strictly before original exit.",
              "Snapshot seconds are floored query-start offsets; exact response completion times are unavailable.",
              "Estimate return as quoted implied USD price divided by recorded entry price minus one. Original ledger uses SOL proceeds, so small valuation differences can remain.",
              "Retain actual original paper result when no earlier eligible AMM quote exists; such trades are unresolved for a hypothetical sub-second exit, not proven impossible to improve.",
              "Never use cached WS prices, pre-signal prices, or later shadow prices as a fill.",
              "No new live trading, historical executable fill guarantee, extra gas model, or compounding is assumed.",
              "Sum dollar results using the original $0.50 stake per trade. Average return is over trade stakes, not account equity."
          ], "primary": primary_summary, "sensitivity": sensitivity, "rows": primary_rows}
(root / "paper-whale-exit-simulation.json").write_text(json.dumps(report, indent=2))
print(json.dumps(primary_summary, indent=2))
