#!/usr/bin/env bash
set -eu
umask 077
unset LOCAL_INFERENCE
if [[ "${1:-}" == "--model" ]];then export LOCAL_INFERENCE=1;fi
if [[ "${1:-}" != "--verify" ]]; then
  read -r -s -p "Choose a local demo password (14–72 characters): " DEMO_PASSWORD
  printf '\n'
else
  DEMO_PASSWORD=$(openssl rand -hex 24)
fi
if [[ ${#DEMO_PASSWORD} -lt 14 || ${#DEMO_PASSWORD} -gt 72 ]]; then echo 'Check password length.'; exit 1; fi
export DEMO_PASSWORD
export PORT=${PORT:-3200} PG_PORT=${PG_PORT:-55329} BI_PORT=${BI_PORT:-4217}
export BETTER_AUTH_URL="http://127.0.0.1:$PORT" BI_URL="http://127.0.0.1:$BI_PORT"
export APP_ORIGIN="$BETTER_AUTH_URL" AUTH_PROVIDER=better-auth SEED_DEMO=1 NEXT_TELEMETRY_DISABLED=1
export COMPOSE_PROJECT_NAME="usage-$(openssl rand -hex 6)"
export DB_PASSWORD="$(openssl rand -hex 20)" ADMIN_TOKEN="$(openssl rand -hex 32)" TOKEN_SECRET="$(openssl rand -hex 32)" CONNECTION_KEY="$(openssl rand -base64 32)" BETTER_AUTH_SECRET="$(openssl rand -hex 32)"
export DATABASE_URL="postgresql://postgres:$DB_PASSWORD@127.0.0.1:$PG_PORT/postgres"
reader=$(openssl rand -hex 20)
dir=$(mktemp -d)
cleanup(){
  if [[ -n "${server:-}" ]]; then kill "$server" 2>/dev/null || true; fi
  docker compose -f compose.yaml down -v >/dev/null
  rm -r "$dir"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
docker compose -f compose.yaml up -d --wait
npm run setup
docker compose -f compose.yaml exec -T usage-db psql -U postgres -v ON_ERROR_STOP=1 <<SQL
create role report_reader login password '$reader';
grant select on usage_event to report_reader;
alter role report_reader set default_transaction_read_only=on;
SQL
curl -fsS --retry 15 --retry-delay 1 --retry-connrefused "$BI_URL/api/health" >/dev/null
USAGE_READER_URL="postgresql://report_reader:$reader@usage-db:5432/postgres" node --experimental-strip-types scripts/provision.ts "$dir/host.env"
(
 unset ADMIN_TOKEN TOKEN_SECRET CONNECTION_KEY DB_PASSWORD reader
 if [[ "${1:-}" = "--verify" ]]; then
   npm test
   npm ci --prefix test/ai-sdk-7 --ignore-scripts --no-fund --no-audit
   npm test --prefix test/ai-sdk-7
 fi
 npm run build
 if [[ "${1:-}" == "--verify" ]];then PORT=3296 node test/inference.mjs;fi
)
# Only the short-lived issuer is required by the app.
export BI_BOARD="$(sed -n 's/^BI_BOARD=//p' "$dir/host.env")"
export BI_ISSUER="$(sed -n 's/^BI_ISSUER=//p' "$dir/host.env")"
(
 unset ADMIN_TOKEN CONNECTION_KEY TOKEN_SECRET DB_PASSWORD DEMO_PASSWORD SEED_DEMO reader
 exec node node_modules/next/dist/bin/next start -H 127.0.0.1 -p "$PORT"
) &
server=$!
if [[ "${1:-}" = "--verify" ]]; then
 curl -fsS --retry 15 --retry-delay 1 --retry-connrefused "$APP_ORIGIN/" >/dev/null
 (unset ADMIN_TOKEN CONNECTION_KEY TOKEN_SECRET DB_PASSWORD DEMO_PASSWORD reader; node --experimental-strip-types test/clerk.integration.ts)
 npm run browser
else
 wait "$server"
fi
