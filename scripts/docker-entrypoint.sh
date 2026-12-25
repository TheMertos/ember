#!/bin/sh
set -eu
# Apply migrations (idempotent), then start. The MCP process is a separate command in the same image:
#   docker run --rm -i --read-only -v ember-data:/data --env-file ember.env ember:local node bin/ember-mcp
if [ "${1:-}" = "node" ] && [ "${2:-}" = "server.js" ]; then
  DATABASE_URL="file:${EMBER_DB_PATH}" node /opt/prisma-cli/node_modules/prisma/build/index.js migrate deploy --config /app/prisma.config.ts >/dev/null
fi
exec "$@"
