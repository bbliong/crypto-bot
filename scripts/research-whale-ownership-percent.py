#!/usr/bin/env python3
"""Read-only cumulative token-sale and remaining-ownership analysis.

Uses quantities, never SOL values or sums of per-transaction sale percentages.
Same-slot events are ordered by exact pre/post balance continuity (with a small
float tolerance inherited from the normalized RPC audit).
"""
import argparse
import collections
import csv
import hashlib
import json
import statistics
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("audit_dir", type=Path)
parser.add_argument("raw_lp_dir", type=Path)
args = parser.parse_args()
root = args.audit_dir
baseline = json.loads((root / "lead-whale-audit.json").read_text())
pool_info = {g["mint"]: g for g in json.loads((root / "same-age-investigation.json").read_text())["poolOutcomes"] if g.get("pool")}


def ledger(events):
    if not events:
        return None
    groups = collections.defaultdict(list)
    for event in events:
        groups[event["slot"]].append(event)
    ordered = []
    current = min(events, key=lambda e: (e["slot"], e["timeMs"]))["tokenPre"]
    opening = current
    for _, group in sorted(groups.items()):
        pending = group[:]
        while pending:
            matches = [e for e in pending if abs(e["tokenPre"] - current) < .001]
            if len(matches) == 1:
                chosen = matches[0]
            elif matches and all(abs(e["tokenPost"] - e["tokenPre"]) < .001 for e in matches):
                chosen = matches[0]
            else:
                raise AssertionError("Unresolved balance ordering or missing transaction")
            ordered.append(chosen)
            current = chosen["tokenPost"]
            pending.remove(chosen)
    bought = sum(e["tokenDelta"] for e in ordered if e["action"] == "BUY")
    sold = sum(-e["tokenDelta"] for e in ordered if e["action"] == "SELL")
    incoming = sum(max(0, e["tokenDelta"]) for e in ordered if e["action"] not in ["BUY", "SELL"])
    outgoing = sum(max(0, -e["tokenDelta"]) for e in ordered if e["action"] not in ["BUY", "SELL"])
    acquired = opening + bought + incoming
    assert abs(current - (acquired - sold - outgoing)) < .001
    first_buy = next((e for e in ordered if e["action"] == "BUY"), None)
    assert acquired > 0
    return {"openingTokens": opening, "grossBoughtTokens": bought,
            "grossSoldTokens": sold, "otherIncomingTokens": incoming,
            "otherOutgoingTokens": outgoing, "remainingTokens": current,
            "totalAcquiredTokens": acquired,
            "cumulativeSoldPct": sold / acquired * 100,
            "remainingOfAcquiredPct": current / acquired * 100,
            "netReductionFromFirstBuyPct": (1 - current / first_buy["tokenPost"]) * 100 if first_buy and first_buy["tokenPost"] else None,
            "grossSoldRelativeToFirstBuyPct": sold / first_buy["tokenPost"] * 100 if first_buy and first_buy["tokenPost"] else None,
            "buyCount": sum(e["action"] == "BUY" for e in ordered),
            "sellCount": sum(e["action"] == "SELL" for e in ordered),
            "orderedSignatures": [e["signature"] for e in ordered]}


rows = []
for token in baseline["tokens"].values():
    if not token["trades"]:
        continue
    events = [e for e in token["events"] if e["role"] == "WHALE"]
    identity = {"mint": token["mint"], "symbol": token["symbol"],
                "paperOutcome": token["outcome"], "paperPnlPct": token["lane5Pnl"]}
    checks = [("PAPER_ENTRY", [e for e in events if e["timeMs"] < token["lane5EntryMs"]]),
              ("PAPER_EXIT", [e for e in events if e["timeMs"] < token["lane5ExitMs"]])]
    g = pool_info.get(token["mint"])
    if g:
        drain = g.get("verifiedDrain")
        if drain:
            tx = json.loads((args.raw_lp_dir / (drain["signature"] + ".json")).read_text())
            slot = tx["slot"]
            # A same-slot sale would need transaction-index ordering; refuse to
            # guess. There are no such ambiguous cases in the frozen cohort.
            assert not any(e["slot"] == slot for e in events)
            checks.append(("BEFORE_FULL_LP_DRAIN", [e for e in events if e["slot"] < slot]))
        for age in [20, 30, 45, 60, 90]:
            target = g["poolStartMs"] + age * 1000
            if drain and drain["timeMs"] <= target:
                continue
            checks.append((f"POOL_AGE_{age}S", [e for e in events if e["timeMs"] <= target - 1000]))
    for checkpoint, selected in checks:
        values = ledger(selected)
        rows.append(identity | {"checkpoint": checkpoint,
                    "status": "QUANTITIES_RECONCILED" if values else "NO_WHALE_EVENTS_NOT_ZERO_OWNERSHIP"}
                    | (values or {}))

summaries = []
for checkpoint in sorted({r["checkpoint"] for r in rows}):
    for outcome in ["BOT_RUG_100", "BOT_WIN", "BOT_LOSS"]:
        group = [r for r in rows if r["checkpoint"] == checkpoint and r["paperOutcome"] == outcome and r["status"] == "QUANTITIES_RECONCILED"]
        if not group:
            continue
        values = [r["cumulativeSoldPct"] for r in group]
        summaries.append({"checkpoint": checkpoint, "paperOutcome": outcome,
                          "tokens": len(group), "medianSoldPct": statistics.median(values),
                          "meanSoldPct": statistics.mean(values),
                          "minSoldPct": min(values), "maxSoldPct": max(values),
                          "medianRemainingPct": statistics.median(r["remainingOfAcquiredPct"] for r in group),
                          "medianNetReductionFromFirstBuyPct": statistics.median(r["netReductionFromFirstBuyPct"] for r in group)})
threshold_counts = []
for threshold in [10, 20, 30, 40, 50]:
    for outcome in ["BOT_RUG_100", "BOT_WIN", "BOT_LOSS"]:
        group = [r for r in rows if r["checkpoint"] == "PAPER_EXIT" and r["paperOutcome"] == outcome and r["status"] == "QUANTITIES_RECONCILED"]
        threshold_counts.append({"thresholdPct": threshold, "paperOutcome": outcome,
                                 "count": len(group), "atOrAbove": sum(r["cumulativeSoldPct"] >= threshold for r in group)})
report = {"start": baseline["startWib"], "end": baseline["endWib"],
          "definition": "Cumulative sold percent = sold token quantity / (opening token balance + all token purchases + other token inflows observed by the checkpoint) * 100. Remaining percent uses the same denominator. Rebuys are included; per-sale percentages are never added.",
          "netOwnershipDefinition": "Net reduction from first buy = 1 - current token balance / first-buy token balance; reported separately from gross turnover.",
          "limitations": ["Paper-exit snapshots cover different holding durations, so they are descriptive outcome comparisons, not predictive inputs.",
                          "Fixed-pool-age rows include only pools still alive at that age; sample counts shrink as early pools drain.",
                          "Late full-LP-drain comparisons include sales after the paper bot already exited. They cannot be used as information at the earlier paper exit.",
                          "Three paper tokens have no identified transaction from the tracked whale. No ownership percentage is imputed for them.",
                          "Token quantities from different mints are not pooled into a single economic position. Group summaries use per-token percentages.",
                          "Percentages describe the tracked whale's acquired token quantity, not a percentage of total mint supply or SOL recovered."],
          "scriptSha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
          "rows": rows, "summaries": summaries, "paperExitThresholdCounts": threshold_counts}
(root / "whale-cumulative-ownership.json").write_text(json.dumps(report, indent=2))
columns = sorted({k for r in rows for k in r if k != "orderedSignatures"})
with (root / "whale-cumulative-ownership.csv").open("w", newline="") as stream:
    writer = csv.DictWriter(stream, fieldnames=columns, lineterminator="\n")
    writer.writeheader()
    writer.writerows({k: v for k, v in r.items() if k != "orderedSignatures"} for r in rows)
print(json.dumps([s for s in summaries if s["checkpoint"] in ["PAPER_EXIT", "BEFORE_FULL_LP_DRAIN"]], indent=2))
