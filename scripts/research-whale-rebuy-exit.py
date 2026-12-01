#!/usr/bin/env python3
"""Offline hypothesis test: additional exit after a large sale without a rebuy.

Uses frozen paper records and observed notification timestamps. This script only
writes research artifacts; it does not change policy files or contact an RPC.
"""
import argparse
import collections
import csv
import datetime
import hashlib
import json
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("audit_dir", type=Path)
parser.add_argument("buy_receipts", type=Path)
args = parser.parse_args()
root = args.audit_dir
audit = json.loads((root / "lead-whale-audit.json").read_text())
trades = json.loads((root / "paper-price-snapshot.json").read_text())["trades"]
sale_receipts = json.loads((root / "observed-whale-signals.json").read_text())
buy_receipts = {r["signature"]: r["receivedAtMs"] for r in json.loads(args.buy_receipts.read_text())}
split_ms = datetime.datetime.fromisoformat("2026-12-01T04:00:00+07:00").timestamp() * 1000
assert len(trades) == 42 and all(t["stakeUsd"] == .5 and t["dryRun"] for t in trades)


def replay(threshold, wait_seconds, extra_quote_delay_ms=0):
    rows = []
    for trade in trades:
        events = sorted((e for e in audit["tokens"][trade["mint"]]["events"]
                         if e["role"] == "WHALE"), key=lambda e: (e["timeMs"], e["slot"]))
        buys = [e for e in events if e["action"] == "BUY"]
        initial = buys[0]["solAmount"] if buys else None
        rebuy_limit = initial * .01 if initial else None
        active = []
        for event in events:
            if event["action"] != "SELL" or event["multipleMints"] or event["solAmount"] < threshold:
                continue
            matched = [s for s in sale_receipts if s["signature"] == event["signature"]
                       and s["mint"] == trade["mint"]]
            if matched and trade["entryTime"] <= matched[0]["receivedAtMs"] < trade["exitTime"]:
                assert len(matched) == 1
                active.append(event | {"receiptMs": matched[0]["receivedAtMs"]})
        old = trade["pnlPercent"]
        row = {"mint": trade["mint"], "symbol": trade["symbol"],
               "split": "EARLIER" if trade["entryTime"] < split_ms else "LATER",
               "originalPnlPct": old, "estimatedPnlPct": old,
               "result": "NO_ACTIVE_LARGE_SALE", "entryMs": trade["entryTime"],
               "originalExitMs": trade["exitTime"], "signalSignature": None,
               "signalReceiptMs": None, "decisionMs": None,
               "observedRebuySol": None, "rebuyThresholdSol": rebuy_limit,
               "latestRebuyInputMs": None, "estimatedExitMs": trade["exitTime"],
               "quoteSnapshotSec": None, "quoteSource": "ORIGINAL_RESULT"}
        if active:
            signal = min(active, key=lambda e: e["receiptMs"])
            decision = signal["receiptMs"] + wait_seconds * 1000
            # A one-second allowance for decoding a received transaction. Amounts
            # come from its primary RPC response, not from future token prices.
            following = [e for e in buys if e["timeMs"] > signal["timeMs"]
                         or (e["timeMs"] == signal["timeMs"] and e["slot"] > signal["slot"])]
            unknown = [e for e in following if e["signature"] not in buy_receipts
                       and e["timeMs"] < decision]
            known = [e for e in following if e["signature"] in buy_receipts
                     and buy_receipts[e["signature"]] + 1000 <= decision]
            rebuy = sum(e["solAmount"] for e in known)
            row.update(signalSignature=signal["signature"], signalReceiptMs=signal["receiptMs"],
                       decisionMs=decision, observedRebuySol=rebuy,
                       latestRebuyInputMs=max((buy_receipts[e["signature"]] + 1000 for e in known), default=None))
            if decision >= trade["exitTime"]:
                row["result"] = "ORIGINAL_EXIT_EARLIER"
            elif unknown:
                row["result"] = "UNOBSERVED_REBUY_NOTIFICATION_KEEP_ORIGINAL"
            elif rebuy >= rebuy_limit:
                row["result"] = "REBUY_CANCELLED_ALERT"
            else:
                candidates = [p for p in trade["priceSnapshots"]
                              if p["source"] == "AMM" and p["priceUsd"] > 0
                              and decision + extra_quote_delay_ms
                              <= trade["entryTime"] + p["sec"] * 1000 < trade["exitTime"]]
                if candidates:
                    sample = min(candidates, key=lambda p: p["sec"])
                    row.update(estimatedPnlPct=(sample["priceUsd"] / trade["entryPriceUsd"] - 1) * 100,
                               result="EXIT_AFTER_WAIT_WITHOUT_REBUY",
                               estimatedExitMs=trade["entryTime"] + sample["sec"] * 1000,
                               quoteSnapshotSec=sample["sec"], quoteSource="POST_DECISION_AMM")
                else:
                    row["result"] = "NO_EARLIER_AMM_QUOTE_KEEP_ORIGINAL"
        if row["latestRebuyInputMs"] is not None:
            assert row["latestRebuyInputMs"] <= row["decisionMs"]
        if row["quoteSource"] == "POST_DECISION_AMM":
            assert row["decisionMs"] + extra_quote_delay_ms <= row["estimatedExitMs"] < row["originalExitMs"]
        rows.append(row)
    summary = {"thresholdSol": threshold, "waitSeconds": wait_seconds,
               "rebuyFractionOfInitialCapital": .01, "extraQuoteDelayMs": extra_quote_delay_ms,
               "rows": rows}
    for split in ["ALL", "EARLIER", "LATER"]:
        group = [r for r in rows if split == "ALL" or r["split"] == split]
        summary[split] = {"count": len(group),
                          "oldUsd": sum(r["originalPnlPct"] * .005 for r in group),
                          "estimatedUsd": sum(r["estimatedPnlPct"] * .005 for r in group),
                          "wins": sum(r["estimatedPnlPct"] > 0 for r in group),
                          "rugs": sum(r["estimatedPnlPct"] <= -99 for r in group),
                          "changedExits": sum(r["result"] == "EXIT_AFTER_WAIT_WITHOUT_REBUY" for r in group)}
    return summary


rules = [replay(threshold, wait) for threshold in [5, 10] for wait in [5, 10, 15]]
# Choose using the earlier period alone; do not use later-period profit to rank.
chosen = max(rules, key=lambda r: r["EARLIER"]["estimatedUsd"])
stress = [replay(chosen["thresholdSol"], chosen["waitSeconds"], delay) for delay in [1000, 2000]]
report = {"period": {"start": audit["startWib"], "end": audit["endWib"], "split": "2026-12-01 04:00:00 WIB"},
          "method": "First observed whale sale after paper entry; preserve TP/SL/timeout. Wait 5/10/15 seconds; cancel alert if observed rebuy reaches 1% of initial whale SOL. Post-decision AMM quote estimates only.",
          "limitations": ["Retrospective hypothesis development on a dataset already explored in earlier analyses; later-period checks are not fresh independent validation.",
                          "Paper price ratios are estimates, not executable historical fills; exact quote completion timestamps and added gas are not modeled.",
                          "Only whale 3azG8rmt is tested; the tracked lead had no sale in this cohort.",
                          "Four rug losses have no qualifying timely signal and remain losses; no claim of universal rug detection."],
          "sourceHashes": {"buyReceipts": hashlib.sha256(args.buy_receipts.read_bytes()).hexdigest(),
                           "script": hashlib.sha256(Path(__file__).read_bytes()).hexdigest()},
          "rules": rules, "chosenByEarlierProfit": chosen,
          "extraDelaySensitivity": stress,
          "chosenResultCounts": dict(collections.Counter(r["result"] for r in chosen["rows"]))}
(root / "whale-rebuy-hypothesis.json").write_text(json.dumps(report, indent=2))
with (root / "whale-rebuy-hypothesis-42.csv").open("w", newline="") as stream:
    writer = csv.DictWriter(stream, fieldnames=list(chosen["rows"][0]), lineterminator="\n")
    writer.writeheader()
    writer.writerows(chosen["rows"])
print(json.dumps({k: chosen[k] for k in ["thresholdSol", "waitSeconds", "ALL", "EARLIER", "LATER"]}, indent=2))
