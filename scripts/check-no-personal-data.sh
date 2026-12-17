#!/usr/bin/env bash
# Blocks commits that contain statements, backups, models or account-number-like strings.
# Install locally:  ln -sf ../../scripts/check-no-personal-data.sh .git/hooks/pre-commit
# Also runs in CI on every push (.github/workflows/privacy-guard.yml).
set -euo pipefail
if [ "${1:-}" = "--all" ]; then files=$(git ls-files); else files=$(git diff --cached --name-only --diff-filter=ACMR); fi
fail=0
for f in $files; do
  case "$f" in
    *.pdf|*.csv|*.xls|*.xlsx|*.xlsm|*.ofx|*.qfx|*statement*.json|*backup*.json|private/*|statements/*|models/*)
      echo "BLOCKED: $f looks like personal financial data"; fail=1;;
  esac
  [ -f "$f" ] || continue
  case "$f" in *.png|*.jpg|*.ico) continue;; esac
  # SSN-like or long account-number-like digit runs (ignores this script itself)
  if [ "$f" != "scripts/check-no-personal-data.sh" ] && grep -nE '\b[0-9]{3}-[0-9]{2}-[0-9]{4}\b|\b[0-9]{4}-[0-9]{4}\b|"(account|acct|ssn|taxId|address)"\s*:' "$f" >/dev/null 2>&1; then
    echo "BLOCKED: $f contains something that looks like an account number, SSN or address field"; fail=1
  fi
  if grep -qE '"fundTerminalVault"\s*:\s*1|"schema"\s*:\s*1,\s*"fund"' "$f" 2>/dev/null && [ "$f" != "app.js" ]; then
    echo "BLOCKED: $f looks like a Fund Terminal backup"; fail=1
  fi
done
[ $fail -eq 0 ] || { echo "Commit refused. Personal data must never be pushed to the repository."; exit 1; }
