#!/usr/bin/env bash
# Runs the Jest suite (or the suites given as arguments) with the clock set to moments that have broken date-dependent
# code or tests before: a normal weekday, a Sunday, 25 Dec, 31 Dec, 1 Jan, and 00:30 / 23:30 IST (where the
# organization's day and the UTC date differ). Uses BEATPLAN_FAKE_NOW (jest.setup.js). Workers: JEST_WORKERS (2).
#   scripts/test-dates.sh                          # whole suite at every moment
#   scripts/test-dates.sh src/__tests__/phase8Screens.test.tsx
set -u
cd "$(dirname "$0")/.."
MOMENTS=(
  "2027-01-12T06:30:00Z  Tue 12:00 IST (normal weekday)"
  "2027-01-17T06:30:00Z  Sun 12:00 IST"
  "2026-12-25T06:30:00Z  25 Dec 12:00 IST (holiday in the demo calendar)"
  "2026-12-31T06:30:00Z  31 Dec 12:00 IST"
  "2027-01-01T06:30:00Z  1 Jan 12:00 IST"
  "2027-01-12T19:00:00Z  Wed 13 Jan 00:30 IST (UTC still the 12th)"
  "2027-01-12T18:00:00Z  Tue 12 Jan 23:30 IST"
  "2026-12-31T19:00:00Z  1 Jan 00:30 IST (UTC still 31 Dec)"
)
fail=0
for m in "${MOMENTS[@]}"; do
  now="${m%% *}"
  out=$(BEATPLAN_FAKE_NOW="$now" npx jest -w "${JEST_WORKERS:-2}" "$@" 2>&1)
  summary=$(printf '%s\n' "$out" | grep -E '^Tests:' | tail -1)
  printf '%-60s %s\n' "$m" "$summary"
  if ! printf '%s\n' "$summary" | grep -q ' 0 failed\|^Tests: *[0-9]* passed'; then
    fail=1
    printf '%s\n' "$out" | grep -E '^FAIL|  ● .* › ' | sort -u | sed 's/^/    /'
  fi
done
exit $fail
