#!/usr/bin/env bash
# Adds a MongoDB record that swaps the logo's bits layer for the test teapot,
# expiring 15 seconds from now.
#   docker compose exec bitwisethought-net ./test-teapot.sh
set -euo pipefail
cd "$(dirname "$0")"

TEST_URL="${TEST_URL:-/test/teapot.png}"   # served by this app; override to test another image
EXPIRY_SECONDS=15

echo "Adding record: url=${TEST_URL}, expires in ${EXPIRY_SECONDS}s"
node seed.js "${TEST_URL}" "${EXPIRY_SECONDS}s"
echo "Reload the page now to see the teapot; it reverts to the normal logo after expiry."
