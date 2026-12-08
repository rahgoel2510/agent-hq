#!/usr/bin/env bash
# One-command setup of Agent HQ on macOS or Linux, served at https://hub.goelagents.in.
# Same steps as setup.ps1: prerequisites, .env, compose up, health, trust (sudo), verify.
#   ./setup.sh              install or repair (safe to run again)
#   ./setup.sh --rebuild    rebuild images after pulling new code
#   ./setup.sh --uninstall  remove hosts entry, trusted CA and containers (add --keep-data to keep the DB)
set -euo pipefail
cd "$(dirname "$0")"

REBUILD=0; UNINSTALL=0; KEEP=0
for a in "$@"; do
  case "$a" in
    --rebuild) REBUILD=1 ;; --uninstall) UNINSTALL=1 ;; --keep-data) KEEP=1 ;;
    *) echo "unknown option $a"; exit 2 ;;
  esac
done

say() { printf '\033[36m==> %s\033[0m\n' "$*"; }
ok() { printf '\033[32m    OK  %s\033[0m\n' "$*"; }
fail() { printf '\033[31m    FAIL %s\033[0m\n' "$*"; exit 1; }
envval() { [ -f .env ] && grep -E "^\s*$1\s*=" .env | tail -1 | cut -d= -f2- | tr -d ' \r' || true; }

DOMAIN="$(envval HQ_DOMAIN)"; DOMAIN="${DOMAIN:-hub.goelagents.in}"
PORT="$(envval HQ_PORT)"; PORT="${PORT:-8000}"
CERT="gateway/local-root-ca.crt"
OS="$(uname -s)"
LINUX_CA=/usr/local/share/ca-certificates/agent-hq-gateway.crt

hosts_ok() { grep -Eq "^\s*127\.0\.0\.1\s+${DOMAIN//./\\.}(\s|$)" /etc/hosts; }

if [ "$UNINSTALL" = 1 ]; then
  say "Stopping containers"
  if [ "$KEEP" = 1 ]; then docker compose down; else docker compose down -v; fi
  say "Removing hosts entry and trusted CA (sudo)"
  sudo sed -i.bak "/[[:space:]]${DOMAIN//./\\.}[[:space:]]*# Agent HQ gateway/d" /etc/hosts
  if [ "$OS" = Darwin ]; then
    sudo security delete-certificate -c "Caddy Local Authority" /Library/Keychains/System.keychain 2>/dev/null || true
  else
    sudo rm -f "$LINUX_CA" && sudo update-ca-certificates --fresh >/dev/null
  fi
  ok "Agent HQ removed"; exit 0
fi

say "Checking prerequisites"
command -v docker >/dev/null || fail "Docker is not installed (Docker Desktop, or Docker Engine + compose plugin)"
docker info >/dev/null 2>&1 || fail "Docker is not running"
docker compose version >/dev/null 2>&1 || fail "'docker compose' plugin missing"
ok "Docker is running"
if ! docker ps --format '{{.Names}}' | grep -qx agent-hq-gateway; then
  if (command -v lsof >/dev/null && sudo lsof -nP -iTCP:443 -sTCP:LISTEN >/dev/null 2>&1); then
    fail "port 443 is in use; stop that service or change the gateway port in docker-compose.yml"
  fi
fi
ok "Port 443 is available"

[ -f .env ] || { cp .env.example .env; ok "Created .env from .env.example"; }

say "Building and starting containers (first build takes a few minutes)"
if [ "$REBUILD" = 1 ]; then docker compose up -d --build; else docker compose up -d; fi

say "Waiting for Agent HQ to become healthy"
for _ in $(seq 60); do
  [ "$(docker inspect -f '{{.State.Health.Status}}' agent-hq 2>/dev/null)" = healthy ] && break
  sleep 3
done
[ "$(docker inspect -f '{{.State.Health.Status}}' agent-hq)" = healthy ] || fail "not healthy; check: docker logs agent-hq"
ok "agent-hq is healthy (also on http://127.0.0.1:$PORT)"

say "Exporting the gateway certificate authority"
for _ in $(seq 20); do docker cp agent-hq-gateway:/data/caddy/pki/authorities/local/root.crt "$CERT" 2>/dev/null && break; sleep 1; done
[ -s "$CERT" ] || fail "could not read the gateway CA; check: docker logs agent-hq-gateway"
ok "Saved $CERT (public certificate only)"

say "Mapping $DOMAIN and trusting the CA (sudo may ask for your password)"
hosts_ok || echo "127.0.0.1 $DOMAIN  # Agent HQ gateway" | sudo tee -a /etc/hosts >/dev/null
if [ "$OS" = Darwin ]; then
  sudo security delete-certificate -c "Caddy Local Authority" /Library/Keychains/System.keychain 2>/dev/null || true
  sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain "$CERT"
  sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder 2>/dev/null || true
else
  sudo cp "$CERT" "$LINUX_CA" && sudo update-ca-certificates >/dev/null
  # Chrome and Firefox on Linux keep their own store (NSS); add the CA there too when certutil exists
  if command -v certutil >/dev/null && [ -d "$HOME/.pki/nssdb" ]; then
    certutil -d "sql:$HOME/.pki/nssdb" -D -n "Agent HQ gateway" 2>/dev/null || true
    certutil -d "sql:$HOME/.pki/nssdb" -A -t "C,," -n "Agent HQ gateway" -i "$CERT"
  fi
fi
hosts_ok || fail "hosts entry missing for $DOMAIN"
ok "hosts entry and trusted CA in place"

say "Verifying https://$DOMAIN"
for p in /overview /agents /api/health; do
  code="$(curl -s --cacert "$CERT" -o /dev/null -w '%{http_code}' "https://$DOMAIN$p" || true)"
  [ "$code" = 200 ] || fail "https://$DOMAIN$p returned '$code'"
  ok "https://$DOMAIN$p -> 200, certificate valid"
done
printf '\n\033[32mAgent HQ is ready: https://%s\033[0m\n' "$DOMAIN"
echo "Next: open Settings and paste your OpenRouter key. Restart your browser so it picks up the new CA."
