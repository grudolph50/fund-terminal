# Security & privacy

**Principle: your financial data never leaves your devices, except for statements you choose to hand to Claude for processing.**

## In the app
| Protection | What it does |
|---|---|
| On-device only | All data is stored in the browser's storage on your iPad. There is no server, no account, no sync service. |
| Encryption at rest (LOCK) | With a passphrase set, everything is stored as AES-256-GCM ciphertext, key derived with PBKDF2-SHA256 (600,000 iterations). The key exists only in memory while unlocked. |
| Auto-lock | Locks after 15 min idle or 5 min in the background; figures are hidden in the app switcher. `LOCK NOW` locks immediately. |
| Encrypted backups | With a passphrase set, backup files are encrypted the same way; safe to keep in iCloud Drive. |
| Network lockdown | A Content Security Policy forbids the app from connecting to any server except its own site, and blocks all third-party scripts, analytics and fonts. Even a bug could not send your data elsewhere. |
| Data minimization | Statement imports keep only: dates, NAV, cash, tickers, quantities, prices, amounts. Any other field (names, addresses, account numbers) is discarded on import; long digit runs in `source` are reduced to the last 4. |

**There is no passphrase recovery.** Keep it in a password manager.

## In the repository
The repository contains **code only**.
- `.gitignore` excludes PDFs, CSVs, spreadsheets, statement/import JSON, backups, and `private/`, `statements/`, `models/`.
- `scripts/check-no-personal-data.sh` runs as a pre-commit hook and in CI (`privacy-guard` workflow) and refuses any commit containing such files, backup contents, or SSN/account-number patterns.
- The nightly data feed (Phase 4) may only publish **whole-market** earnings dates and **benchmark** prices — never a list derived from your holdings, because the site's files are publicly readable.

## When you give statements to Claude
- Statements are processed in a temporary working area **outside** the repository. Only the minimal import JSON (format in STATEMENT_FORMAT.md) is produced; no names, addresses or full account numbers.
- Working copies are deleted from the session's container once the import file is delivered. The container itself is ephemeral.
- Files you upload remain in that conversation's history under your Claude account's privacy settings; delete the conversation if you want them gone.
- You can black out your name, address and account number before uploading — they aren't needed.

## Your side
- Use a device passcode / Face ID on the iPad (this also enables iPadOS hardware encryption).
- Enable two-factor authentication on GitHub.
- Set a passphrase in `LOCK` before entering real data.
