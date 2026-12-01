# Adaptive 90/60 hold guards

Adaptive policy review remains every 15 minutes and after trade/shadow completion.
The worker applies the smallest of the current dynamic hold timeout, 90 seconds
for a first symbol, and 60 seconds for the next entry after an observed Adaptive
trade loss of at least 99%. TP/SL/trailing, pool-age caps and emergency LP exits
can close a position earlier. Only Lane 5 uses these added caps.

First means the first executed Adaptive occurrence of a Unicode-normalized,
trimmed, case-insensitive symbol in all surviving Flash history. It does not reset
daily or at policy reload. Mint remains the token identity. Unknown symbols are
kept separate by mint and conservatively capped at 90 seconds; a later resolved
symbol is registered. The assigned cap stays attached to the position.

A pending post-rug guard is consumed by one opened Adaptive position. A rug on
that trade rearms it. Shadow removal after an already profitable exit does not
arm a guard. A concurrent position opened before an observed rug is not changed
retroactively. State survives restart and is initialized from canonical historical
ledgers with duplicate backup versions removed.

Files under `data/follower-flash`:

- `token-metadata-cache.json`: mint-indexed GMGN metadata; Dexscreener fallback.
  Historical repairs are an overlay and do not overwrite original trade ledgers.
- `adaptive-guard-config.json`: independent enable switch and 90/60 limits.
  These are additional ceilings, not replacements for adaptive policy parameters.
- `adaptive-guard-state.json`: seen symbols/mints and pending rug trigger.
- Trade records store `adaptiveGuard`, entry/exit policy snapshots, policy
  changes and pool creation time. Dashboard displays effective hold limits and
  the rug trigger. Old trades are not relabeled as having used the new guards.

The evaluator appends actual terminal rug events, handles guard triggers in event
order, and carries context from before the rolling window. A candidate with no
usable price observation at its intended exit is marked invalid, not assigned a
last positive price. Auto-promote retains its existing candidate ranking and
safety selection. Historical replays use nominal price snapshots, not guaranteed
executable fills; recovered metadata does not prove historical availability.

Activation is paper mode. Configuration changes require a worker restart with no
open positions; do not erase guard state on a policy reload. To roll back only
the added guards, set `enabled` false and restart the worker when positions are
closed. Preserve metadata/history and state for audit.
