#!/bin/sh
# Run pending TypeORM migrations, then start the server. `set -e` guarantees
# the server never boots against a half-migrated schema: if the migration
# fails the container exits non-zero and the orchestrator restarts/alerts.
set -eu

echo "[entrypoint] running database migrations"
node node_modules/typeorm/cli.js migration:run -d dist/database/data-source.js

echo "[entrypoint] starting server"
exec node dist/main
