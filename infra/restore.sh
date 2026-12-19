#!/usr/bin/env bash
# Load a backup into a new server, before Veridair has run there: infra/restore.sh <folder>
# The backup must come from the TimescaleDB version named in docker-compose.yml.
set -euo pipefail
from=${1:?Usage: infra/restore.sh <folder>}
test -s "$from/veridair.dump" && test -s "$from/objects.tgz"
sql() { docker compose exec -T db psql -U veridair -d veridair -v ON_ERROR_STOP=1 -qtA "$@"; }

docker compose up --detach --wait db
if [ "$(sql -c "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")" != 0 ]; then
  echo "This database already has data, so nothing was restored." >&2
  exit 1
fi
# A dump holds no roles. The start-up step gives this one its password and limits.
sql -c "CREATE ROLE veridair_ro NOLOGIN" \
  -c "CREATE EXTENSION IF NOT EXISTS timescaledb" -c "SELECT timescaledb_pre_restore()" > /dev/null
docker compose exec -T db pg_restore -U veridair -d veridair --exit-on-error < "$from/veridair.dump"
sql -c "SELECT timescaledb_post_restore()" -c "ANALYZE" > /dev/null
docker compose run --rm --no-deps -T api tar -C /data/objects -xz < "$from/objects.tgz"
echo "Restored. Start Veridair with: docker compose up --build --detach --wait caddy worker"
