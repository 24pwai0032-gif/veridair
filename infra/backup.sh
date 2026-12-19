#!/usr/bin/env bash
# Save the database, models and reports: infra/backup.sh <new folder>
set -euo pipefail
to=${1:?Usage: infra/backup.sh <new folder>}
mkdir "$to" && chmod 700 "$to"
docker compose exec -T db pg_dump -U veridair -Fc veridair > "$to/veridair.dump"
docker compose exec -T api tar -C /data/objects -cz . > "$to/objects.tgz"
ls -lh "$to"
