# AP Scorecard: Whale vs Paper AMM Price Timeline

The 15 scheduled AP scorecards include all 3 Standard lanes, the original Net 10% variants, and 9 additional paper-only variants (Net 5%, 45-second grace with Net 10%, and 3-minute token-age delay with Net 10%). Each active lane card includes a 10-trade comparison table with:

- Whale BUY: first detected target-wallet BUY before the AP entry, with event price and journal-observed WIB time.
- AP BUY: the selected final (`probe: 2`) `AP_PAPER_QUOTE` for the exact lane and mint, matched within 5 seconds of `openedAt`.
- Whale SELL: nearest detected target-wallet SELL before the AP exit, with event price and journal-observed WIB time.
- AP SELL: the selected `AP_MONITOR_QUOTE` for the exact lane and mint, requested within 5 seconds before `closedAt`.

## Evidence and interpretation

- Whale events are parsed from `journalctl --user -u crypto-bot-wallet-follower.service` for the last 24 hours. Prices are taken from the event's logged `Price` detail. The displayed event time is the journal receipt/observation time, not a guaranteed on-chain block timestamp.
- AP route prices are unit prices calculated from the recorded AMM quote input/output amounts and SOL/USD value. They are paper quotes, not executed fills or wallet transaction prices.
- AP quotes require an exact lane + mint match. For AP BUY, match only the selected final probe (`probe: 2`) within 5 seconds on either side of `openedAt`: the entry timestamp can precede quote-ticket creation by a few milliseconds, even though that selected quote is the one used for the paper entry. For AP SELL, match only a selected exit-intent quote requested at or before `closedAt`, no more than 5 seconds earlier. This excludes routine monitor quotes and post-exit lookahead.
- Bundler polling for scenario entry must pass the exact AP lane key into each evaluator. Calling the default evaluator only addresses the legacy Net10 lane; added Net5, 45s-grace, and 3m-delay variants otherwise keep `bundlerPct=0` and cannot enter.
- An earlier matcher incorrectly required AP BUY `requestedAt <= openedAt`; this made legitimate entry quotes recorded milliseconds afterward display as `UNKNOWN`. Current matching checks the selected trade quote and bounded timestamp skew instead.
- Whale SELL means a sell event was observed; it does not mean the whale fully exited unless the event explicitly has a `SELL_ALL`/full-exit marker.
- When evidence is absent or cannot be matched, the report displays `UNKNOWN`; it does not estimate a price.
- The report renderer only reads state, quote history, and service journal. It does not alter trading settings, submit swaps, or restart the follower service.

## Verification

Run the matcher tests:

```bash
node --test tests/scorecard-trade-comparison.test.mjs
```

Render all 15 images (the same command used by the 30-minute cron wrapper):

```bash
bash scripts/cron-send-scorecards.sh
```

The wrapper emits one `data/scorecard-<lane>.png` image for each of the 15 configured AP lanes. New lanes without closed trades still receive a card showing no closed-trade rows; do not interpret initial cash as realized PnL.
