# data/

Written nightly by the GitHub Action (Phase 4). The app reads these on launch; both are optional.

- `earnings.json` — `{ "updated": "2026-12-17", "events": [{ "ticker": "AAPL", "date": "2027-01-28", "time": "AMC" }] }`
  Contains the whole market's upcoming calendar, so it reveals nothing about your holdings.
- `prices.json` — `{ "updated": "...", "prices": { "SPY": { "2026-11-28": 590.12 } } }`
  Daily closes for benchmark components and any tickers used for decision scoring.
