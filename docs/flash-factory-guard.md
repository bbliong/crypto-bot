# Factory guard — Lane 5

The guard is opt-in via `factoryGuard` in
`data/follower-flash/adaptive-behavior-config.json`. It reads the config for each
entry, including reentries. All fields in the example committed with this change
are required. Missing files, malformed JSON, invalid wallet addresses, missing or
nonpositive numeric limits, and disabled config turn the guard off. Existing
positions keep their captured factory limits across config changes and restarts;
the policy component still follows policy reviews.
Lane 1–4 keep their existing gates and deadlines.

A creator must be explicitly resolved by the unchanged dev-watcher path or the
shared GMGN security enrichment. Successful GMGN results are retained by mint,
including calls without a tracker and responses that arrive during a quote.
Later empty responses do not erase identity. A holder must have an explicit
creator tag; the configured dev, fee payer and pool label are not identity evidence.
Unknown creators retain the existing behavior: this guard cannot protect a pool
whose creator has not been identified.

For configured creators, fresh entries older than 60 seconds are rejected with
`FACTORY_ENTRY_TOO_OLD`. Fresh positions have a pool-age exit deadline of
`min(policy cap, 60 seconds)`. Reentries use
`min(their existing reentry allowance, 150 seconds)`; the policy's fresh-entry cap
does not replace that allowance. Reentries at/past their exit deadline cannot open.
The actual limits come from config; these numbers describe the supplied example.

`behaviorState.factoryPool` and `factoryExitCapSeconds` persist the effective
pool-age cap at entry, and `effectiveParams.maxPoolAgeSeconds` records it too.
`factoryPoolAgeCapSeconds` retains the configured factory bound separately, so a
later policy increase can relax the policy component up to that bound.
The existing common helper handles active positions, detached positions and dump
recovery. Price ticks also enforce the factory deadline. Factory exits use
`POOL_AGE_CAP_<n>S`. A later tighter policy fresh cap can still exit earlier.

`DEV_HOLDING_BAND` remains a hold deadline **from entry**. Its deadline is converted
to pool age (`age at entry + band hold cap`) before taking the minimum with the
factory cap. Existing symbol/post-rug hold limits, policy hold, TP, SL and trailing
also remain active. For example, a BAND reentry at pool age 110 with a 60-second
hold and factory pool-age cap 150 exits by pool age 150, after at most 40 seconds.
It is not immediately expired by treating the BAND's 60-second hold as pool age.

Fresh factory starters at age <=60 seconds are skipped with
`FACTORY_STARTER_SKIP` when the **actual quote pool account owner** is Meteora DAMM
v2. The code uses `getAccountInfo` via the existing RPC URL and matches only known
AMM owners. Owner results are cached by mint and pool (bounded to 512 mints);
migration changes the cache key. Failed/unknown owner results are not cached.
A missing, ambiguous/multihop or unreadable pool venue cancels the factory entry
with `FACTORY_VENUE_UNAVAILABLE`; it never infers a venue from GMGN's label.
Factory rejections appear in entry-wait audit, activity and rejected-token shadow.
Starter skip does not apply to reentries or when its config switch is false.

## Program identity

Meteora DAMM v2 is `cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG`.
`Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB` is legacy DAMM v1,
not v2. The existing `KNOWN_AMM_PROGRAMS` table recognizes both; this guard
matches v2 specifically. The original brief named v2 but supplied the v1 ID.

Primary references:
- [Meteora DAMM v2 program/changelog](https://github.com/MeteoraAg/docs/blob/main/developer-guides/damm-v2/changelog.mdx)
- [Meteora DAMM v1 program](https://github.com/MeteoraAg/damm-v1-sdk/blob/main/README.md)

## Verification and rollout

Run with `/home/bbliong/.local/bin/node --import tsx --test`:
`tests/flash-factory-guard.test.mjs`,
`scripts/test-flash-adaptive-behavior.mjs`,
`scripts/test-flash-adaptive-entry-integration.mjs`, and
`scripts/test-flash-post-exit-reentry-integration.mjs`.

This change is prepared in an isolated worktree. It does not restart services,
apply policy or alter `flash-settings.json`. Muse handles installation and runtime
verification. Test runtime evidence is not a claim that the live bot is running
this patch.
