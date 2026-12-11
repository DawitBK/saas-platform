#!/bin/sh
# Runs a command now and then again every DEMO_FRESH_INTERVAL_SECONDS (default 3600), for ever. It is what keeps a sandbox's demo data
# from going stale: every "last 30 days" panel of a demo that is left alone empties a month after it was seeded.
#
#   demo-fresh.sh node dist/seed-demo.js --allow-production --top-up
#
# The command must be safe to run again and again (the demo top-up changes nothing when the data is already current). Its exit code
# says what to do: 0 is fine; 3 means "there is no demo data in this database, so there is nothing to keep current" (a stack that was
# never seeded); anything else is a failure, which is reported and tried again after the interval. The loop itself never stops.
interval="${DEMO_FRESH_INTERVAL_SECONDS:-3600}"
case "$interval" in
  '' | *[!0-9]*) echo "demo-fresh: DEMO_FRESH_INTERVAL_SECONDS must be a whole number of seconds, not '$interval'" >&2; exit 2 ;;
esac
[ "$#" -gt 0 ] || { echo "demo-fresh: no command given" >&2; exit 2; }

while true; do
  "$@"
  code=$?
  case "$code" in
    0) ;;
    3) echo "demo-fresh: there is no demo data in this database; nothing to keep current" ;;
    *) echo "demo-fresh: the run failed (exit code $code); trying again in $interval seconds" >&2 ;;
  esac
  sleep "$interval"
done
