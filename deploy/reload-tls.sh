#!/usr/bin/env bash
set -Eeuo pipefail
source /opt/xinli/current/deploy/runtime.sh
require_root
exec 9> "$STATE/deploy.lock"
flock -w 1200 9 || fail 'Deployment is still running; the next TLS timer check will retry the reload.'
compose "$STATE/current.env" exec -T nginx nginx -t
compose "$STATE/current.env" exec -T nginx nginx -s reload
sleep 1
verify_release "$STATE/current.env"
