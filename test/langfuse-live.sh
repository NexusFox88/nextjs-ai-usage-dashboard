#!/usr/bin/env bash
# Run on a clean Linux runner without application credentials.
set -euo pipefail
umask 077
tmp=$(mktemp -d)
project="cost-$(openssl rand -hex 8)"
compose() { docker compose -p "$project" -f "$tmp/stack.json" "$@"; }
cleanup() {
  if [[ -s "$tmp/stack.json" ]]; then compose down -v >/dev/null; fi
  rm -r "$tmp"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# Use the upstream release with only loopback ports on the runner.
curl -fsSL --retry 3 "https://raw.githubusercontent.com/langfuse/langfuse/56b5f7acf3c22270c4c249d1ee9d26e2309750eb/docker-compose.yml" -o "$tmp/upstream.yml"
echo "a1abd7f9985171529fc61e473bbf447dfb49f3cc1c49a8573fca0427d86357ee  $tmp/upstream.yml" | sha256sum -c -
key() { openssl rand -hex 32; }
export TELEMETRY_ENABLED=false LANGFUSE_IMAGE_TAG=4.106.0
export LANGFUSE_INIT_ORG_ID=sample LANGFUSE_INIT_PROJECT_ID=ledger
export LANGFUSE_INIT_PROJECT_PUBLIC_KEY="pk-lf-$(key)" LANGFUSE_INIT_PROJECT_SECRET_KEY="sk-lf-$(key)"
export NEXTAUTH_SECRET="$(key)" ENCRYPTION_KEY="$(key)" SALT="$(key)"
export CLICKHOUSE_PASSWORD="$(key)" REDIS_AUTH="$(key)" POSTGRES_PASSWORD="$(key)"
export DATABASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@postgres:5432/postgres"
export MINIO_ROOT_PASSWORD="$(key)"
export LANGFUSE_S3_EVENT_UPLOAD_SECRET_ACCESS_KEY="$MINIO_ROOT_PASSWORD" LANGFUSE_S3_MEDIA_UPLOAD_SECRET_ACCESS_KEY="$MINIO_ROOT_PASSWORD"
docker compose --env-file /dev/null -p "$project" -f "$tmp/upstream.yml" config --format json |
  node -e '
    const stack = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const s = stack.services;
    delete s["langfuse-ai-gateway"];
    for (const service of Object.values(s)) {
      delete service.ports;
      service.restart = "no";
    }
    s["langfuse-web"].ports = ["127.0.0.1::3000"];
    s.postgres.ports = ["127.0.0.1::5432"];
    console.log(JSON.stringify(stack));
  ' > "$tmp/stack.json"
compose up -d --quiet-pull
compose exec -T postgres createdb -U postgres ledger
compose exec -T postgres psql -U postgres -d ledger -v ON_ERROR_STOP=1 < scripts/schema.sql
export DATABASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@$(compose port postgres 5432)/ledger"
export LF_HTTP="http://$(compose port langfuse-web 3000)"
curl -fsS --retry 45 --retry-delay 3 --retry-all-errors --max-time 5 "$LF_HTTP/api/public/health" >/dev/null
# Keep the regular HTTPS-only reconciliation client and certificate validation.
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -addext 'subjectAltName=IP:127.0.0.1' -keyout "$tmp/key" -out "$tmp/cert" 2>/dev/null
NODE_EXTRA_CA_CERTS="$tmp/cert" node test/langfuse-live.mjs "$tmp"
