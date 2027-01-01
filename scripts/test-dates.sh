#!/usr/bin/env bash
# Runs the Jest suite (or the suites given as arguments) with the clock set to moments that have broken date-dependent
# code or tests before: a normal weekday, a Sunday, 25 Dec, 31 Dec, 1 Jan, and 00:10 / 00:30 / 23:30 IST (where the
# organization's day and the UTC date differ). Uses BEATPLAN_FAKE_NOW (jest.setup.js). Workers: JEST_WORKERS (2).
#   scripts/test-dates.sh                          # whole suite at every moment
#   scripts/test-dates.sh src/__tests__/phase8Screens.test.tsx
# The contract tests (contractDrift, masterListDrift, deepLinkCoverage) read the backend checkout: BEATPLAN_BACK_DIR,
# else the neighbouring ../beatplan_back when there is one. Without either they are skipped — not a failure, but said
# at the start and after every moment. Use a checkout that does not move during the run (a `git archive` snapshot).
set -u
cd "$(dirname "$0")/.."
if [ -z "${BEATPLAN_BACK_DIR:-}" ] && [ -d ../beatplan_back/src ]; then
  BEATPLAN_BACK_DIR="$(cd ../beatplan_back && pwd)"
  export BEATPLAN_BACK_DIR
fi
if [ -n "${BEATPLAN_BACK_DIR:-}" ] && [ -d "$BEATPLAN_BACK_DIR/src" ]; then
  printf 'Backend for the contract tests: %s\n' "$BEATPLAN_BACK_DIR"
else
  printf 'NOTE: no backend checkout (set BEATPLAN_BACK_DIR, or put beatplan_back next to this repo):\n'
  printf '      the contract tests (contractDrift, masterListDrift, deepLinkCoverage) are SKIPPED at every moment.\n'
fi
MOMENTS=(
  "2027-01-12T06:30:00Z  Tue 12:00 IST (normal weekday)"
  "2027-01-17T06:30:00Z  Sun 12:00 IST"
  "2026-12-25T06:30:00Z  25 Dec 12:00 IST (holiday in the demo calendar)"
  "2026-12-31T06:30:00Z  31 Dec 12:00 IST"
  "2027-01-01T06:30:00Z  Fri 1 Jan 12:00 IST"
  "2027-01-03T06:30:00Z  Sun 3 Jan 12:00 IST (first Sunday of the year)"
  "2027-01-12T19:00:00Z  Wed 13 Jan 00:30 IST (UTC still the 12th)"
  "2027-01-12T18:00:00Z  Tue 12 Jan 23:30 IST"
  "2027-01-12T18:40:00Z  Wed 13 Jan 00:10 IST (a day only minutes old)"
  "2026-12-31T19:00:00Z  1 Jan 00:30 IST (UTC still 31 Dec)"
)
fail=0
skipped_any=0
for m in "${MOMENTS[@]}"; do
  now="${m%% *}"
  out=$(BEATPLAN_FAKE_NOW="$now" npx jest -w "${JEST_WORKERS:-2}" "$@" 2>&1)
  summary=$(printf '%s\n' "$out" | grep -E '^Tests:' | tail -1)
  printf '%-60s %s\n' "$m" "$summary"
  # a failure is a failed test, or no summary at all (Jest did not run); "skipped" alone is not one
  if [ -z "$summary" ] || printf '%s\n' "$summary" | grep -qE '[0-9]+ failed'; then
    fail=1
    printf '%s\n' "$out" | grep -E '^FAIL|  ● .* › ' | sort -u | sed 's/^/    /'
  fi
  if printf '%s\n' "$summary" | grep -qE '[0-9]+ skipped'; then
    skipped_any=1
    printf '    (%s skipped: see the note on the contract tests above)\n' "$(printf '%s\n' "$summary" | grep -oE '[0-9]+ skipped' | grep -oE '[0-9]+')"
  fi
done
if [ "$skipped_any" = 1 ]; then
  printf 'NOTE: some tests were SKIPPED (not counted as failures)'
  if [ -z "${BEATPLAN_BACK_DIR:-}" ]; then printf ' — the contract tests need BEATPLAN_BACK_DIR'; fi
  printf '.\n'
fi
exit $fail
