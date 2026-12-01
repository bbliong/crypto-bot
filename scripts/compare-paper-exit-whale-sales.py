#!/usr/bin/env python3
"""Compare actual recorded Lane 5 paper exit times with observed whale sales.

Consumes the fixed overnight audit snapshot. Positive gap means paper exited
before the whale transaction; negative means the whale transaction came first.
Block timestamps have second resolution, so gaps are approximate.
"""
import argparse
import collections
import csv
import datetime
import json
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("audit", type=Path)
parser.add_argument("--threshold-sol", type=float, default=10)
args = parser.parse_args()
audit = json.loads(args.audit.read_text())
zone = datetime.timezone(datetime.timedelta(hours=7))


def timestamp(ms):
    return datetime.datetime.fromtimestamp(ms / 1000, zone).isoformat(timespec="milliseconds")


def relation(event, exit_ms):
    if event is None:
        return "NO_OBSERVED_LARGE_SALE"
    return "PAPER_BEFORE_WHALE" if exit_ms < event["timeMs"] else "PAPER_AFTER_WHALE"


rows = []
counts = {"first_large_sale": collections.defaultdict(collections.Counter),
          "largest_sale": collections.defaultdict(collections.Counter)}
for token in audit["tokens"].values():
    if token["lane5EntryMs"] is None:
        continue
    entry, exit_ms = token["lane5EntryMs"], token["lane5ExitMs"]
    # Test the identified whale explicitly; exclude netting across several mints.
    sales = sorted((e for e in token["events"]
                    if e["action"] == "SELL" and e["role"] == "WHALE"
                    and not e["multipleMints"] and e["solAmount"] >= args.threshold_sol),
                   key=lambda e: (e["timeMs"], e["slot"], e["signature"]))
    first = sales[0] if sales else None
    largest = max(sales, key=lambda e: e["solAmount"]) if sales else None
    row = {"mint": token["mint"], "symbol": token["symbol"],
           "outcome": token["outcome"], "paper_pnl_pct": token["lane5Pnl"],
           "paper_entry_wib": timestamp(entry), "paper_exit_wib": timestamp(exit_ms),
           "paper_exit_reason": token["lane5Reason"], "threshold_sol": args.threshold_sol,
           "large_sale_count": len(sales)}
    for label, event in [("first_large_sale", first), ("largest_sale", largest)]:
        category = relation(event, exit_ms)
        counts[label][token["outcome"]][category] += 1
        row.update({f"{label}_relation": category,
                    f"{label}_time_wib": timestamp(event["timeMs"]) if event else None,
                    f"{label}_sol": event["solAmount"] if event else None,
                    f"{label}_fraction_of_whale_tokens": event["fractionSold"] if event else None,
                    f"{label}_seconds_after_paper_exit": round((event["timeMs"] - exit_ms) / 1000, 3) if event else None,
                    f"{label}_before_paper_entry": event["timeMs"] < entry if event else None,
                    f"{label}_signature": event["signature"] if event else None})
    rows.append(row)

rows.sort(key=lambda r: r["paper_entry_wib"])
assert len(rows) == 42 and len({r["mint"] for r in rows}) == 42
assert collections.Counter(r["outcome"] for r in rows) == {
    "BOT_WIN": 25, "BOT_LOSS": 9, "BOT_RUG_100": 8}
output = args.audit.parent / "paper-exit-vs-whale-sales.csv"
with output.open("w", newline="") as stream:
    writer = csv.DictWriter(stream, fieldnames=list(rows[0]), lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
print(json.dumps({"start_wib": audit["startWib"], "end_wib": audit["endWib"],
                  "threshold_sol": args.threshold_sol, "counts": counts,
                  "note": "First and largest are observed within the fixed audit window; absence is not an exit before a future sale. BlockTime has second resolution."}, indent=2))
