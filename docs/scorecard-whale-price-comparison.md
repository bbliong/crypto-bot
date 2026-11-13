# AP Scorecard: Whale vs Paper AMM Price Timeline

The six scheduled AP scorecards now include a 10-trade comparison table with:

- Whale BUY: first detected target-wallet BUY before the AP entry, with event price and journal-observed WIB time.
- AP BUY: nearest recorded `AP_PAPER_QUOTE` for the exact lane and mint to `openedAt`.
- Whale SELL: nearest detected target-wallet SELL before the AP exit, with event price and journal-observed WIB time.
- AP SELL: nearest recorded `AP_MONITOR_QUOTE` for the exact lane and mint to `closedAt`.

## Evidence and interpretation

- Whale events are parsed from `journalctl --user -u crypto-bot-wallet-follower.service` for the last 24 hours. Prices are taken from the event's logged `Price` detail. The displayed event time is the journal receipt/observation time, not a guaranteed on-chain block timestamp.
- AP route prices are unit prices calculated from the recorded AMM quote input/output amounts and SOL/USD value. They are paper quotes, not executed fills or wallet transaction prices.
- Whale logs are matched by the token mint's 8-character prefix; AP quotes require an exact lane + mint match. AP BUY/SELL use the latest eligible quote at or before the persisted `openedAt`/`closedAt`; later quotes are never used.
- Whale SELL means a sell event was observed; it does not mean the whale fully exited unless the event explicitly has a `SELL_ALL`/full-exit marker.
- When evidence is absent or cannot be matched, the report displays `UNKNOWN`; it does not estimate a price.
- The report renderer only reads state, quote history, and service journal. It does not alter trading settings, submit swaps, or restart the follower service.

## Verification

Run the matcher tests:

```bash
node --test tests/scorecard-trade-comparison.test.mjs
```

Render all six images (the same command used by the 30-minute cron wrapper):

```bash
bash scripts/cron-send-scorecards.sh
```

The wrapper emits the six `data/scorecard-<lane>.png` images for Telegram delivery.
