#!/usr/bin/env bash
set -Eeuo pipefail
SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source "$SCRIPT_DIR/runtime.sh"
require_root

version=${1:-}
[[ $version =~ ^[0-9a-f]{40}$ ]] || fail 'Pass the full Git commit SHA.'
target="$ROOT/releases/$version"
[[ -f $target/deploy/compose.prod.yaml ]] || fail 'Release files are missing.'
[[ -f $SECRET_ENV ]] || fail 'Production environment file is missing.'
install -d -m 0700 "$STATE" "$BACKUPS"
exec 9> "$STATE/deploy.lock"
flock -w 1200 9 || fail 'Another deployment is still running.'

install_maintenance() {
  install -m 0644 "$target/deploy/xinli-backup.service" /etc/systemd/system/xinli-backup.service
  install -m 0644 "$target/deploy/xinli-backup.timer" /etc/systemd/system/xinli-backup.timer
  install -m 0755 "$target/deploy/reload-tls.sh" /usr/local/sbin/xinli-reload-tls
  install -m 0644 "$target/deploy/xinli-tls-renew.service" /etc/systemd/system/xinli-tls-renew.service
  install -m 0644 "$target/deploy/xinli-tls-renew.timer" /etc/systemd/system/xinli-tls-renew.timer
  systemctl daemon-reload
  systemctl enable --now xinli-backup.timer
  systemctl enable --now xinli-tls-renew.timer
}

if [[ -f $STATE/current.env ]] && grep -Fxq "APP_VERSION=$version" "$STATE/current.env"; then
  verify_release "$STATE/current.env"
  install_maintenance
  echo "Release $version is already deployed and verified."
  exit 0
fi

for name in POSTGRES_PASSWORD XINLI_DB_PASSWORD SESSION_SECRET ORIGIN_PASSWORD WECHAT_APPID WECHAT_APP_SECRET AI_BASE_URL AI_MODEL AI_API_KEY; do
  value=$(env_value "$name")
  [[ -n $value && $value != *REPLACE_WITH* ]] || fail "Missing production value for $name."
done
for name in POSTGRES_PASSWORD XINLI_DB_PASSWORD SESSION_SECRET ORIGIN_PASSWORD; do
  [[ $(env_value "$name") =~ ^[0-9a-f]{64}$ ]] || fail "$name must be a 64-character hex value."
done
[[ $(env_value WECHAT_APPID) =~ ^wx[0-9a-f]{16}$ ]] || fail 'Invalid WeChat AppID.'
[[ $(env_value AI_BASE_URL) == https://* ]] || fail 'Production AI URL must use HTTPS.'
[[ $(env_value ORIGIN_HOST) =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*$ ]] || fail 'Set ORIGIN_HOST to the certificate IP or hostname.'
[[ -s /etc/xinli/letsencrypt/live/xinli-origin/fullchain.pem && -s /etc/xinli/letsencrypt/live/xinli-origin/privkey.pem ]] ||
  fail 'Provision the origin TLS certificate before deploying.'
openssl x509 -in /etc/xinli/letsencrypt/live/xinli-origin/fullchain.pem -checkend 3600 -noout ||
  fail 'Origin certificate expires within one hour; renew it before deploying.'
[[ -x /opt/xinli/certbot-venv/bin/certbot ]] || fail 'Install the isolated Certbot before deploying.'

candidate="$STATE/candidate.env"
printf 'APP_VERSION=%s\nRELEASE_DIR=%s\n' "$version" "$target" > "$candidate"
compose "$candidate" config --quiet
printf '"Basic %s" 1;\n' "$(printf 'xinli_origin:%s' "$(env_value ORIGIN_PASSWORD)" | openssl base64 -A)" \
  > /etc/xinli/anyservice-credentials.conf
compose "$candidate" build app
compose "$candidate" up -d --wait postgres

compose "$candidate" exec -T postgres sh -c \
  'psql -U postgres -d postgres -v ON_ERROR_STOP=1 --set=app_password="$XINLI_DB_PASSWORD"' <<'SQL'
SELECT format('CREATE ROLE xinli LOGIN PASSWORD %L', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'xinli') \gexec
ALTER DATABASE xinli OWNER TO xinli;
SQL

backup_database "$candidate"
compose "$candidate" run --rm --no-deps app node server/db/migrate.js

recover() {
  local result=$?
  trap - ERR
  echo 'Deployment failed. Database backups have been retained.' >&2
  if [[ -f $STATE/current.env ]]; then
    echo 'Attempting to restart the previous application image with the existing database.' >&2
    compose "$STATE/current.env" up -d --no-deps --no-build --wait app &&
      compose "$STATE/current.env" up -d --no-deps --force-recreate nginx || true
  fi
  exit "$result"
}
trap recover ERR
compose "$candidate" up -d --no-deps --wait app
compose "$candidate" up -d --no-deps --force-recreate nginx
verify_release "$candidate"
trap - ERR
if [[ -f $STATE/current.env ]]; then cp -- "$STATE/current.env" "$STATE/previous.env"; fi
mv -- "$candidate" "$STATE/current.env"
ln -sfn "$target" "$ROOT/current"
install_maintenance
printf '%s %s deployment_verified\n' "$(date -u +%FT%TZ)" "$version" >> "$STATE/history.log"
echo "Release $version is healthy on port 8081."
compose "$STATE/current.env" ps
