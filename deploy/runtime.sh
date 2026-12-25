#!/usr/bin/env bash
# Shared by the release scripts. This file is sourced, never sources the secret env file.
set -Eeuo pipefail
umask 077

ROOT=/opt/xinli
STATE=$ROOT/state
SECRET_ENV=/etc/xinli/prod.env
BACKUPS=/var/backups/xinli

fail() { printf '%s\n' "$*" >&2; exit 1; }
require_root() { [[ ${EUID} -eq 0 ]] || fail 'Use root or sudo -n for deployment.'; }
env_value() {
  local value
  value=$(sed -n "s/^${1}=//p" "$SECRET_ENV" | tr -d '\r')
  if [[ $value == \"*\" || $value == \'*\' ]]; then value=${value:1:${#value}-2}; fi
  printf '%s' "$value"
}

release_dir() {
  local target
  target=$(sed -n 's/^RELEASE_DIR=//p' "$1")
  [[ $target =~ ^/opt/xinli/releases/[0-9a-f]{40}$ ]] || fail 'Invalid release directory.'
  [[ -d $target ]] || fail 'Release directory is missing.'
  printf '%s' "$target"
}

compose() {
  local release_env=$1 target
  shift
  target=$(release_dir "$release_env")
  docker compose --project-directory "$ROOT" --env-file "$SECRET_ENV" \
    --env-file "$release_env" -f "$target/deploy/compose.prod.yaml" "$@"
}

backup_database() {
  local release_env=$1 backup_file
  backup_file="$BACKUPS/xinli-$(date -u +%Y%m%dT%H%M%S)-${RANDOM}.dump"
  compose "$release_env" exec -T postgres pg_dump -U postgres -d xinli -Fc > "$backup_file.partial"
  [[ -s $backup_file.partial ]] || fail 'Database backup is empty.'
  mv -- "$backup_file.partial" "$backup_file"
  printf 'Database backup saved to %s\n' "$backup_file"
}

verify_release() {
  local release_env=$1 origin_url=http://127.0.0.1:8081 origin_host target
  local -a origin_options=(--noproxy '*')
  target=$(release_dir "$release_env")
  if grep -Fq 'listen 443 ssl;' "$target/deploy/nginx.conf"; then
    origin_host=$(env_value ORIGIN_HOST)
    [[ $origin_host =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*$ ]] || fail 'Set a valid ORIGIN_HOST for TLS verification.'
    origin_url="https://$origin_host:8081"
    origin_options+=(--connect-to "$origin_host:8081:127.0.0.1:8081")
  fi
  compose "$release_env" exec -T app node -e '
    const { Pool } = require("pg");
    (async () => {
      const pool = new Pool({connectionString: process.env.DATABASE_URL});
      try {
        const result = await pool.query("SELECT version FROM xl_schema_migrations ORDER BY version");
        if (!result.rows.some(r => r.version === 1) || !result.rows.some(r => r.version === 2)) throw Error("Database schema is incomplete");
        const health = await fetch("http://127.0.0.1:3000/healthz");
        if (!health.ok || !(await health.json()).ok) throw Error("HTTP health check failed");
        const local = await fetch("http://127.0.0.1:3000/api/auth/local", {method:"POST"});
        if (local.status !== 404) throw Error("Local login must be disabled");
        const auth = await fetch("http://127.0.0.1:3000/api/data", {method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
        if (auth.status !== 401) throw Error("Business API must require authentication");
        console.log("Database, HTTP, local-login and authentication checks passed.");
      } finally { await pool.end(); }
    })().catch(e => {console.error(e.message); process.exitCode=1;});'
  local ready=0
  for attempt in {1..15}; do
    if compose "$release_env" exec -T nginx nginx -t; then ready=1; break; fi
    sleep 1
  done
  [[ $ready == 1 ]] || fail 'Nginx did not become ready.'
  local response
  response=$(mktemp)
  printf 'header = "X-AnyService-Authorization: Basic %s"\n' \
    "$(printf 'xinli_origin:%s' "$(env_value ORIGIN_PASSWORD)" | openssl base64 -A)" |
    curl --config - "${origin_options[@]}" --silent --show-error --fail --max-time 20 "$origin_url/healthz" > "$response"
  grep -Eq '"ok"[[:space:]]*:[[:space:]]*true' "$response"
  rm -f -- "$response"
  [[ $(curl "${origin_options[@]}" --silent --show-error --output /dev/null --write-out '%{http_code}' --max-time 10 "$origin_url/healthz") == 403 ]] ||
    fail 'Origin is reachable without its credential.'
}
