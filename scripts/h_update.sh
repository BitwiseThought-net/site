#!/usr/bin/env bash
docker compose down && unzip -o ../bitwisethought-site.zip -d ./ && docker compose up -d --build
