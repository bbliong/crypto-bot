# Adaptive entry wait — 3 December 2026

Lane 5 waits at least 10 seconds from the original successful entry gate before
requesting a fresh BUY route. Both RPC and wallet-activity detection paths capture
`rulesPassedAtMs` immediately after the security/WS gate returns, before any
metadata refresh or quote request. Quote and revalidation latency can make the
actual signal-to-entry interval longer than 10 seconds.

Lane 1–4 entries run independently without the added delay. WS tracking remains
active until both branches finish. The Adaptive branch polls cancellation every
250 ms, rechecks security using the existing API checks, verifies the original
WS wave thresholds (8 SOL buy, 18 unique buyers, 3 SOL net), then obtains a new
route. Tokens originally confirmed through the PumpSwap graduation fallback can
instead pass a fresh check of that same fallback. The worker rechecks current
policy, pool age, LP status and WS flow again after the route returns.

The pending entry cancels if the worker stops/is disabled, browser/tracker is
unavailable, policy disallows entry, pool exceeds the current gate or lifetime
cap, LP is removed, the original wave no longer qualifies, security fails, a
fresh Dev/Lead entry into another token is observed, or no valid BUY route is
available. PumpSwap reserve reductions caused by buys do not themselves indicate
LP removal. Existing anti-decoy route checks remain in force.

Only a successfully opened position consumes the first-symbol/post-rug guard.
Its hold clock starts at actual entry. Review every 15 minutes, post-event
promotion, policy exits and the 6-token/2-hour sample selection are unchanged.

`data/follower-flash/adaptive-entry-waits.jsonl` is an append-only event journal
for both completed and cancelled waits. Each event has an ID (`mint:signal-ms`),
phase and `recordedAtMs`. Entry records include:

- `rulesPassedAtMs`, `waitStartedAtMs`, `waitCompletedAtMs`, `delayMs`;
- `recheckedAtMs`, `quoteRequestedAtMs`, `quoteReceivedAtMs`;
- `enteredAtMs`, `signalToEntryMs`, or a cancellation `reason`.

Quote retry requests are separate journal events; the trade snapshot holds the
latest quote request. Open positions and closed trades retain `adaptiveEntryWait`.
Runtime state exposes the delay and pending waits. Historical trades are not
backfilled with invented signal times. These timestamps are timing/audit data,
not a raw websocket or quote payload archive. Graceful shutdown writes a terminal
cancellation. Pending buys are not resumed after restart, preventing stale entry;
an ungraceful process kill can leave an incomplete journal sequence.

In real mode, a selected real Lane 5 also uses the delay. Existing `ALL_REAL`
behavior still submits one physical buy for the first fixed lane and compares
Adaptive on paper after the delay; it never submits a second physical buy merely
because the branches have different entry times. Activating this change does not
enable real trading.

Verification:

```sh
node --import tsx --test scripts/test-flash-adaptive-entry-wait.mjs scripts/test-flash-adaptive-entry-integration.mjs
```
