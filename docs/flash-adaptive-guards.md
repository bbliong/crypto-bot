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

`REENTRY_n` continuations bypass the first-symbol guard: they neither wait for
the parent's 90-second window nor receive a new first-symbol hold cap. The
parent's post-rug window and any pending 60-second post-rug guard still apply.
The active policy pool-age cap, pause switch, per-mint reentry limit, exit-relative
gain threshold and reentry window still gate every continuation; a rugged mint
remains blocked permanently.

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

## Post-exit shadow lifecycle (2 December 2026)

After a priced paper Adaptive exit, start `POST_EXIT_SHADOW` immediately, including
when another comparison lane still holds the mint or a large LP withdrawal caused
the exit. Other lanes can start shadow once the last position closes. Actual
terminal losses and shutdown exits do not start a new watch.

Post-exit watches have no ten-minute timeout or rejected-token queue limit. They
end after two no-liquidity router replies (`AMM_NO_ROUTE_2X`) or a fresh observed
Dev/Lead entry into another mint (`DEV_NEW_TOKEN` / `LEAD_NEW_TOKEN`). A large LP
removal by itself is recorded as `lpRemovalObserved`; it does not prove all routes
are unavailable. Ordinary bundler activity, sells, stale messages and same-mint
buys do not terminate a watch. RPC rotation evidence requires a signed pool
creation or a buy/swap with positive owned token balance change; GMGN wallet and
token activity also supply typed, timestamped entries. Rotation metadata is saved
in `endContext`.

The AMM shadow cadence is 10 seconds, with an initial probe and an in-flight guard.
Live positions retain priority, so shadow quotes can be skipped while positions
are active. WS observations continue during those gaps. Rejected-entry research
keeps its existing ten-minute and queue limits, also using the 10-second cadence.

`data/follower-flash/shadow-prices/<mint>-<start-ms>.jsonl` contains continuing WS
price samples (minimum spacing two seconds) and AMM observations. The in-memory
arrays keep recent samples only; finalization loads the complete stream into the
existing `rejected-watches.jsonl` record. This is sampled price history, not a raw
websocket frame archive. `shadow-active-state.json` checkpoints active watches and
actor-entry context every ten seconds and at lifecycle transitions. Graceful
shutdown suspends watches; restart restores them and primes known-wallet activity
for rotations observed during downtime. Periodic tab reload resubscribes active
post-exit watches rather than finalizing them.

The multi-lane state exposes `shadowMonitoring` with the cadence, active mints,
WS/AMM sample counts and LP-removal flags. This update changes monitoring only;
entry/exit trading guardrails and the 90/60-second Adaptive guards still apply.

## Sampel evaluasi: maksimal 6 token / 2 jam

Disetujui user 3 Desember 2026. Evaluasi 15 menit dan auto-promote menggunakan maksimal 6 token Adaptive unik terbaru berdasarkan waktu entry dalam 2 jam terakhir. Jika hanya ada 3 histori valid, pakai 3; tidak diisi dengan histori lama. Jika rentang 2 jam kosong, fallback ke maksimal 6 histori valid terakhir lintas waktu. Semua data tetap disimpan, dan bootstrap state pengaman tetap memakai histori lengkap. Metadata sampel tercatat pada `rollingBacktest.historySelection` serta `evaluationHistory` pada policy/history hasil auto-promote.
