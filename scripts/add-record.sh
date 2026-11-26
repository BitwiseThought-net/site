#!/usr/bin/env bash
# Adds a record to MongoDB: the page will show the image at URL until the expiry.
#
#   ./add-record.sh <image-url> <expiry>
#
# expiry is either a duration from now:   30s   5m   2h   1h30m   1h30m15s
#            or a datetime:               2026-12-01T18:30:00Z   2026-12-01T18:30:00-08:00
#
#   docker compose exec bitwisethought-net ./add-record.sh "https://example.com/pic.png" 30s
set -euo pipefail
cd "$(dirname "$0")"

usage() {
  cat >&2 <<'USAGE'
Usage: ./add-record.sh <image-url> <expiry>

  <image-url>  http(s) URL of the image (or a site path such as /test/teapot.png)
  <expiry>     a duration from now: 30s, 5m, 2h, 1h30m, 1h30m15s
               or a datetime: 2026-12-01T18:30:00Z (include a timezone; none = UTC)

Example:
  ./add-record.sh "https://example.com/pic.png" 30s
USAGE
  exit 2
}

[ "$#" -eq 2 ] || usage
URL="$1"
EXPIRY="$2"

case "$URL" in
  http://*|https://*|/*) ;;
  *) echo "Error: the URL must start with http:// or https://" >&2; usage ;;
esac

# Duration (needs a unit: h, m and/or s) or a datetime (contains a date such as 2026-12-01).
if [[ "$EXPIRY" =~ ^([0-9]+h)?([0-9]+m)?([0-9]+s)?$ && -n "$EXPIRY" ]]; then
  :
elif [[ "$EXPIRY" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2} ]]; then
  :
else
  echo "Error: expiry must be like 30s, 5m, 2h, 1h30m, or a datetime like 2026-12-01T18:30:00Z" >&2
  usage
fi

exec node seed.js "$URL" "$EXPIRY"
