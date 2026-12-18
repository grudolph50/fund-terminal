# data/

Written nightly by the `data-feed` GitHub Action (`scripts/update-feeds.mjs`). The app reads these on launch; both are optional.

- `earnings.json` — `{ "updated": "2026-12-17", "events": [{ "ticker": "AAPL", "date": "2027-01-28", "time": "AMC" }] }`
  The **whole market's** upcoming calendar (~90 days), so it reveals nothing about your holdings. The app keeps only the tickers you own, on your device.
- `prices.json` — `{ "updated": "...", "tickers": [...], "prices": { "SPY": { "2026-11-28": 590.12 } } }`
  Daily dividend-adjusted closes (total return) since 2025-01-01 for a **fixed** list of benchmark ETFs (broad US, style, international, bonds, gold, sectors). See `BENCH` in the script.

Privacy rule: these lists are never generated from your positions. To add a benchmark component, add it to `BENCH` by hand.
- `quotes.json` — `{ "updated": "...", "asOf": "2026-12-17", "closes": { "AAPL": 231.4, ... } }`
  Latest close for **every US-listed stock and ETF** (from the exchanges' public symbol directories). The app keeps only the tickers your fund has held or traded, on your device, so exits and trims keep getting scored after they leave your statements.
