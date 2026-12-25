#!/usr/bin/env bash
set -Eeuo pipefail
SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source "$SCRIPT_DIR/runtime.sh"
require_root
[[ -f $STATE/previous.env ]] || fail 'No previous verified release exists.'
exec 9> "$STATE/deploy.lock"
flock -w 1200 9 || fail 'Another deployment is still running.'
previous_target=$(release_dir "$STATE/previous.env")
grep -Fq 'listen 443 ssl;' "$previous_target/deploy/nginx.conf" ||
  fail 'Previous release predates TLS. Choose a TLS-enabled release instead of restoring an HTTP origin.'
backup_database "$STATE/current.env"
compose "$STATE/previous.env" up -d --no-deps --no-build --wait app
compose "$STATE/previous.env" up -d --no-deps --force-recreate nginx
verify_release "$STATE/previous.env"
cp -- "$STATE/current.env" "$STATE/rollback-from.env"
cp -- "$STATE/previous.env" "$STATE/current.env"
cp -- "$STATE/rollback-from.env" "$STATE/previous.env"
target=$(release_dir "$STATE/current.env")
ln -sfn "$target" "$ROOT/current"
printf '%s %s rollback_verified\n' "$(date -u +%FT%TZ)" "${target##*/}" >> "$STATE/history.log"
echo 'Application rollback verified. Database data was preserved.'
