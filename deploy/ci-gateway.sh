#!/usr/bin/env bash
# Installed outside release directories. SSH forced command for this project only.
set -Eeuo pipefail
umask 077
[[ ${EUID} -eq 0 ]] || exit 1
if [[ ! ${SSH_ORIGINAL_COMMAND:-} =~ ^deploy\ ([0-9a-f]{40})$ ]]; then
  echo 'Only deploy <40-character Git SHA> is allowed.' >&2
  exit 1
fi
version=${BASH_REMATCH[1]}
install -d -m 0700 /opt/xinli/state
exec 8> /opt/xinli/state/upload.lock
flock -w 1200 8
archive=$(mktemp /opt/xinli/state/release.XXXXXXXX.tar.gz)
trap 'rm -f -- "$archive"' EXIT
head -c 104857601 > "$archive"
[[ $(stat -c %s "$archive") -lt 104857601 ]] || { echo 'Archive too large.' >&2; exit 1; }
python3 - "$archive" "$version" <<'PY'
import pathlib, sys, tarfile
archive, version = sys.argv[1:]
destination = pathlib.Path('/opt/xinli/releases') / version
exists = destination.exists()
with tarfile.open(archive, 'r:gz') as bundle:
    total = 0
    for member in bundle.getmembers():
        p = pathlib.PurePosixPath(member.name)
        if p.is_absolute() or '..' in p.parts or not (member.isdir() or member.isfile()):
            raise SystemExit('Unsupported archive entry')
        allowed = p.parts and (p.parts[0] in ('server', 'deploy') or member.name in ('package.json', 'package-lock.json', 'miniprogram/lib/planner.js') or (member.isdir() and member.name in ('miniprogram', 'miniprogram/lib')))
        if not allowed:
            raise SystemExit('Unexpected archive path')
        total += member.size
        if total > 209715200:
            raise SystemExit('Expanded release too large')
    if exists:
        for member in bundle.getmembers():
            if member.isfile():
                file = destination / member.name
                if not file.is_file() or file.is_symlink() or file.read_bytes() != bundle.extractfile(member).read():
                    raise SystemExit('Existing release differs from uploaded commit')
    else:
        destination.mkdir(parents=True, mode=0o755)
        bundle.extractall(destination, filter='data')
PY
bash "/opt/xinli/releases/$version/deploy/deploy.sh" "$version"
