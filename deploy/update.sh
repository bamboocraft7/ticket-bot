#!/usr/bin/env bash
# Holt die neueste Version und startet den Bot neu (Daten bleiben erhalten).
set -euo pipefail
cd "$(dirname "$0")/.."
git pull
docker compose -f docker-compose.yml -f deploy/docker-compose.server.yml up -d --build
docker image prune -f >/dev/null
echo "Update abgeschlossen."
