# AP biggest-pool routing and `little pool hit`

## What the resolver reads

The AP route helper reads the in-page GMGN endpoint `/api/v1/token_info/sol/{mint}`. The live response observed for this project uses the flat field `data.biggest_pool_address`; it does not expose a `data.token.biggest_pool` object or a list of all AMM pools. GMGN's field is a provider-designated address, not an independently measured ranking of on-chain vault reserves.

## AP BUY selection

1. Try GMGN's `biggest_pool_address` first.
2. If that pool does not produce a valid quote, try the whale event's `pairAddress` once, provided it is present and differs from the biggest-pool address.
3. If both candidates fail, abort the paper BUY and refund the reservation; do not create a filled position.
4. Pin the successful pool address to probe 2 and the paper position/SELL path. Do not silently switch pools between the BUY and SELL quotes.

The audit records `routePolicy: BIGGEST_THEN_WHALE`, `selectedPoolSource` (`GMGN_BIGGEST_POOL` or `WHALE_PAIR`), `sourcePairAddress`, `selectedPairAddress`, and each bounded `candidateAttempts` entry. The token-info address cache is successful-response-only, keyed by browser page + mint, with a 2-second TTL and in-flight request coalescing.

## Interpreting errors

- `BIGGEST_POOL_UNAVAILABLE`: the route helper could not resolve the required provider address. With the observed schema, this was caused by reading the wrong JSON path; it is not proof that the token has no AMM pool.
- `little pool hit (v2)`: the GMGN route endpoint returned no usable quote for that request. The error contains no output amount or price impact and does not, by itself, prove that on-chain reserves are low or removed.
- AP paper probes are quote checks, not on-chain swaps.

## Socks verification snapshot

For mint `88WGUDTgEaC7rjVzP9WF5Ad9RD8T9WFYhovJNhgNUjhe`, the archived whale BUY event used PumpSwap pair `3vJ3YWdRMEUzxZg8SLFAem1vwMn4Cjm42SATb4CZDWho`. The live GMGN token-info response returned `6KQ66sMgCVLV5F1y79aeZcXF2Z4FtmY3mn6iyAkCPt4U` as its current biggest-pool address. A read-only quote check at `34,482,759` lamports returned API code `40000404`, `little pool hit (v2)`, and no quote for the whale pair, the GMGN biggest pool, and an unpinned route. This is a point-in-time observation, not a historical reserve measurement and not proof of why the provider rejected the routes.

## Validation and safety

- Unit tests cover the flat token-info response, short-lived resolution caching, and SELL resolution.
- AP runner tests cover biggest-pool-first selection, whale-pair fallback, audit provenance, and pinning the chosen pool to probe 2.
- The live quote check is read-only. It does not submit an order.
- Worker restarted with the operator's approval and verified active at PID `587872` from `2026-11-15 22:43:53 WIB`; the GMGN CDP/WebSocket reconnected and heartbeat resumed.
- Read-back safety settings remain `enabled=false`, `autobuyScenario=DRY_RUN`, `autoSell=false`; since restart the log check found 0 `swap_batch_order` and 0 `AUTO-BUY REAL ORDER` entries.
- No post-restart AP pool-selection event has been observed yet. The live route check above remains read-only and returned no quote.

## Deferred

On-chain reserve/depth gating is not part of this patch. Correctly reading vault balances requires program-specific pool account decoders for PumpSwap, Meteora variants, and any other supported AMM. Do not treat the GMGN label or `little pool hit` string as a reserve measurement. An unpinned automatic-route fallback is also deferred because its actual pool must be identified and pinned before the paper position can be modeled consistently.
