# Statement import format

Each Baird statement you give Claude becomes one JSON file that the app imports (**DATA → IMPORT STATEMENT**).
One file = one performance period. Re-importing a file with the same `periodEnd` replaces it.

```json
{
  "source": "Baird monthly statement, acct …1234",
  "periodStart": "2026-11-01",
  "periodEnd":   "2026-11-30",
  "nav": 152340.55,
  "cash": 8120.10,
  "opening": {                       // only on the FIRST statement ever imported
    "nav": 140000.00,
    "holdings": [{ "ticker": "AAPL", "qty": 100, "price": 225.10 }]
  },
  "holdings": [
    { "ticker": "AAPL", "name": "Apple Inc", "qty": 120, "price": 231.40, "type": "EQUITY" },
    { "ticker": "VOO",  "name": "Vanguard S&P 500 ETF", "qty": 20, "price": 540.00, "type": "ETF" }
  ],
  "transactions": [
    { "date": "2026-11-05", "type": "BUY",  "ticker": "AAPL", "qty": 20, "price": 228.00, "amount": -4560.00 },
    { "date": "2026-11-14", "type": "SELL", "ticker": "XYZ",  "qty": 50, "price": 41.20,  "amount": 2060.00 },
    { "date": "2026-11-15", "type": "DIV",  "ticker": "AAPL", "amount": 30.00 },
    { "date": "2026-11-01", "type": "DEP",  "amount": 5000.00 },
    { "date": "2026-11-20", "type": "WD",   "amount": 1000.00 },
    { "date": "2026-11-30", "type": "INT",  "amount": 12.40 },
    { "date": "2026-11-30", "type": "FEE",  "amount": -25.00 }
  ],
  "benchPrices": { "SPY": { "2026-11-28": 590.12 } }   // optional, until the nightly feed exists
}
```

Rules
- `type` is EQUITY, ETF, FUND, BOND or MMF. New ETF/FUND/BOND/MMF holdings start as PASSIVE coverage; new stocks start as UNCOVERED.
- Baird's cash sweep / money market is reported as `cash`, not as a holding.
- **Privacy:** the file contains no name, address or full account number. The app discards any field not shown here on import.
- `amount` is the cash effect on the account (buys negative, sells positive), net of commissions.
- `price` on holdings is the statement's month-end mark.
- `DEP` / `WD` are external flows (money in/out of the fund). They are excluded from returns.
- `INT` and `FEE` land in the "CASH/FEES" contribution line.
- Corporate actions (splits, spin-offs, mergers) are converted to equivalent BUY/SELL/qty adjustments and noted in `source`.
- Claude checks that `nav ≈ cash + Σ(qty × price)` and that the transactions bridge last month's holdings to this month's before handing you the file.

## How the numbers are computed
For each period (previous statement → this statement):

    P&L_i       = MV_end − MV_start − buys + sells + dividends
    denominator = NAV_start + Σ(external flow × fraction of period remaining)   (Modified Dietz)
    contrib_i   = P&L_i / denominator
    fund return = (NAV_end − NAV_start − net flows) / denominator

Fund returns are chained geometrically (time-weighted). Each BUY/SELL is tagged from the position size just before the trade:
INITIATE (from zero), ADD, TRIM, EXIT (to zero). The decision ledger (DECS) scores every trade from its price to the latest
known price, in dollars and relative to the primary benchmark.
