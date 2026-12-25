#!/usr/bin/env bash
set -Eeuo pipefail
SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source "$SCRIPT_DIR/runtime.sh"
require_root
[[ -f $STATE/current.env ]] || fail 'No verified production release.'
exec 9> "$STATE/deploy.lock"
flock -w 1200 9 || fail 'Another deployment is still running.'
backup_database "$STATE/current.env"
