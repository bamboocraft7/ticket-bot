#!/usr/bin/env bash
# Voxel Bot – Einrichtung auf einem frischen Ubuntu/Debian-Server (als root ausführen).
#   curl -fsSL https://raw.githubusercontent.com/bamboocraft7/ticket-bot/master/deploy/install.sh | sudo bash
set -euo pipefail

REPO="https://github.com/bamboocraft7/ticket-bot.git"
DIR="/opt/voxel-bot"

if [ "$(id -u)" -ne 0 ]; then echo "Bitte als root ausführen (sudo)."; exit 1; fi
exec </dev/tty   # Eingaben auch bei "curl | bash" von der Tastatur lesen

echo "== Voxel Bot – Einrichtung =="

# 1) Docker + Git installieren
if ! command -v docker >/dev/null 2>&1; then
  echo "-> Installiere Docker …"
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker >/dev/null 2>&1 || true
if ! command -v git >/dev/null 2>&1; then apt-get update -qq && apt-get install -y -qq git; fi

# 2) Code holen
if [ -d "$DIR/.git" ]; then git -C "$DIR" pull -q; else git clone -q "$REPO" "$DIR"; fi
cd "$DIR"

# 3) Einstellungen abfragen (nur beim ersten Mal)
if [ ! -f .env ]; then
  read -rp "Discord Bot-Token: " TOKEN
  read -rp "Discord Client ID: " CLIENT_ID
  read -rp "Discord Client Secret: " CLIENT_SECRET
  read -rp "Server-ID für sofortige Slash-Commands (leer = global): " GUILD_ID
  IP="$(curl -fsS https://api.ipify.org || hostname -I | awk '{print $1}')"
  DEFAULT_DOMAIN="${IP//./-}.sslip.io"
  read -rp "Domain fürs Dashboard [${DEFAULT_DOMAIN}]: " DOMAIN
  DOMAIN="${DOMAIN:-$DEFAULT_DOMAIN}"

  cat > .env <<ENV
DISCORD_TOKEN=${TOKEN}
DISCORD_CLIENT_ID=${CLIENT_ID}
DISCORD_CLIENT_SECRET=${CLIENT_SECRET}
DEV_GUILD_ID=${GUILD_ID}
DOMAIN=${DOMAIN}
PUBLIC_URL=https://${DOMAIN}
PORT=3000
SESSION_SECRET=$(openssl rand -base64 48 | tr -d '\n=+/')
ENCRYPTION_KEY=$(openssl rand -hex 32)
POSTGRES_PASSWORD=$(openssl rand -hex 24)
BOT_OWNER_IDS=
LOG_LEVEL=info
NODE_ENV=production
ENV
  chmod 600 .env
  echo "-> .env angelegt (Schlüssel wurden zufällig erzeugt)."
fi

# 4) Firewall öffnen, falls ufw aktiv ist
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null
fi

# 5) Starten (startet nach einem Neustart des Servers automatisch wieder)
docker compose -f docker-compose.yml -f deploy/docker-compose.server.yml up -d --build

DOMAIN="$(grep '^DOMAIN=' .env | cut -d= -f2)"
echo
echo "=================================================================="
echo " Fertig! Voxel Bot läuft jetzt dauerhaft."
echo
echo " 1. Trage im Discord Developer Portal unter OAuth2 → Redirects ein:"
echo "      https://${DOMAIN}/auth/callback"
echo " 2. Dashboard öffnen:  https://${DOMAIN}"
echo
echo " Logs:        cd ${DIR} && docker compose logs -f bot"
echo " Update:      bash ${DIR}/deploy/update.sh"
echo "=================================================================="
