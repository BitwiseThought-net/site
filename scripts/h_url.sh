#!/usr/bin/env bash
expiry="${2:-30s}"
docker compose exec bitwisethought-net ./add-record.sh "$1" $expiry
