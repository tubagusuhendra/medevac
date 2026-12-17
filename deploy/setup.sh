#!/usr/bin/env bash
# One-time setup on the server: creates .env (random DB password) and the JWT signing key.
# Safe to re-run: never overwrites an existing .env or key.
set -euo pipefail
cd "$(dirname "$0")/.."

mkdir -p deploy/secrets
if [ ! -f deploy/secrets/jwt_private.pem ]; then
  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out deploy/secrets/jwt_private.pem
  # 644 on purpose: the container runs as a non-root user and the file is a bind-mounted secret;
  # the directory itself is 700 so only the deploy user (and root) can reach it on the host.
  chmod 644 deploy/secrets/jwt_private.pem
  chmod 700 deploy/secrets
  echo "created deploy/secrets/jwt_private.pem"
fi

if [ ! -f .env ]; then
  cp deploy/.env.example .env
  pw=$(openssl rand -hex 24)
  sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=${pw}|" .env
  sed -i "s|^MINIO_ROOT_PASSWORD=.*|MINIO_ROOT_PASSWORD=$(openssl rand -hex 24)|" .env
  # Gateway API key: only its SHA-256 goes into .env; the key itself is printed once for the gateway.
  gw=$(openssl rand -hex 32)
  sed -i "s|^GATEWAY_API_KEY_SHA256=.*|GATEWAY_API_KEY_SHA256=$(printf %s "$gw" | sha256sum | cut -d' ' -f1)|" .env
  echo "gateway API key (store it in the monitor gateway, it is not saved here): ${gw}"
  # Default password of users created by a master-data import; printed once, never stored elsewhere.
  ip=$(openssl rand -base64 18 | tr -d '/+=')
  sed -i "s|^IMPORT_DEFAULT_PASSWORD=.*|IMPORT_DEFAULT_PASSWORD=${ip}|" .env
  echo "import default password (share it with new users out of band): ${ip}"
  chmod 600 .env
  echo "created .env  -> edit PUBLIC_URL and COOKIE_SECURE before the first start"
else
  echo ".env already exists, left untouched"
fi
