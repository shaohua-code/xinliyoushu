#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

if [[ ${EUID} -ne 0 ]]; then
  echo 'Run with sudo bash deploy/bootstrap.sh.' >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1; then
  . /etc/os-release
  if [[ ${ID} != ubuntu || ${VERSION_ID} != 24.04 ]]; then
    echo 'Automatic Docker installation supports Ubuntu 24.04. Install Docker Compose first on other systems.' >&2
    exit 1
  fi
  apt-get update
  apt-get install -y ca-certificates curl openssl
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  cat > /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: ${UBUNTU_CODENAME:-$VERSION_CODENAME}
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi

command -v openssl >/dev/null
command -v curl >/dev/null
command -v flock >/dev/null
docker compose version
systemctl enable --now docker
install -d -m 0755 /opt/xinli/releases
install -d -m 0700 /opt/xinli/state /etc/xinli /var/backups/xinli

if [[ ! -e /etc/xinli/prod.env ]]; then
  cat > /etc/xinli/prod.env <<EOF
POSTGRES_PASSWORD=$(openssl rand -hex 32)
XINLI_DB_PASSWORD=$(openssl rand -hex 32)
SESSION_SECRET=$(openssl rand -hex 32)
ORIGIN_PASSWORD=$(openssl rand -hex 32)
ORIGIN_HOST=REPLACE_WITH_CERTIFICATE_IP_OR_HOSTNAME
WECHAT_APPID=REPLACE_WITH_REAL_APPID
WECHAT_APP_SECRET=REPLACE_WITH_REAL_APP_SECRET
AI_BASE_URL=REPLACE_WITH_HTTPS_MODEL_API
AI_MODEL=REPLACE_WITH_MODEL_ID
AI_API_KEY=REPLACE_WITH_REAL_AI_KEY
EOF
fi
chmod 0600 /etc/xinli/prod.env
echo 'Host prepared. Fill /etc/xinli/prod.env before deploying. Existing secrets were preserved.'
