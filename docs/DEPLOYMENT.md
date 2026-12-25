# Deployment

Both modes run the same standalone server on a loopback port and put TLS in front.

## Tailscale (private tailnet)

1. `cp .env.example ~/.config/ember/ember.env && chmod 600 ~/.config/ember/ember.env`; set
   `EMBER_MODE=tailscale`, `EMBER_BASE_URL=https://<host>.<tailnet>.ts.net:8450`, `EMBER_MASTER_KEY=$(openssl rand -hex 32)`, `EMBER_DB_PATH=$HOME/.local/share/ember/ember.sqlite`, `PORT=4300`, `HOSTNAME=127.0.0.1`.
2. `yarn install --frozen-lockfile && yarn build`
3. Install the unit from `deploy/ember.service` (header comment has the commands). `journalctl --user -u ember` shows the one-time setup token on first start.
4. Publish on the tailnet (read the current mappings first, never reset them, never use Funnel):
   ```bash
   tailscale serve status
   tailscale serve --bg --https=8450 http://127.0.0.1:4300
   ```
5. Verify: `curl -s https://<host>.<tailnet>.ts.net:8450/api/health` -> `{"status":"ok",...}`; open `/panel/setup` with the token.

From the host itself the MagicDNS name may not connect; use `curl -sk --resolve <name>:8450:<tailscale ip> https://<name>:8450/api/health`.

## Public domain

1. DNS A/AAAA to your server; a reverse proxy (Caddy/nginx/Traefik) terminates TLS and proxies to `127.0.0.1:4300`, passing `X-Forwarded-For`. Example Caddy: `ember.example.org { reverse_proxy 127.0.0.1:4300 }`.
2. `EMBER_MODE=public`, `EMBER_BASE_URL=https://ember.example.org`, `EMBER_BEHIND_PROXY=true`, `EMBER_TRUSTED_PROXIES=127.0.0.1`. Without them EMBER refuses to start.
3. The operator panel is disabled by default in public mode. Enabling it (`EMBER_PANEL_ENABLED=true`) exposes the login to the internet: keep the throttling in mind and consider restricting `/panel` and `/api/panel` at the proxy to your own addresses.
4. HSTS is sent by EMBER; do not terminate TLS below TLS 1.2.

## Docker

```bash
docker build -t ember:local .
cp .env.example .env   # fill EMBER_MODE, EMBER_BASE_URL, EMBER_MASTER_KEY
docker compose up -d   # binds 127.0.0.1:3000, read-only rootfs, non-root uid 10001, volume ember-data:/data
docker compose logs ember | grep "setup token"
# MCP in the same image (stdio), sharing the data volume:
docker run --rm -i --read-only --user 10001 -v ember_ember-data:/data --env-file .env ember:local node bin/ember-mcp
```
In Docker the SQLite volume must be shared by the web and MCP containers as the same uid.

## Operations

* Backups: copy the database with `VACUUM INTO` (consistent) or stop the service; the file holds only ciphertext and metadata.
* Upgrades: `git pull && yarn install --frozen-lockfile && yarn build && systemctl --user restart ember` (migrations run in `ExecStartPre`). Restart the MCP child (new Hermes session) so it loads the new `dist/mcp.mjs`.
* Retention: expired and terminal links are wiped by a one-minute sweep; rows older than `EMBER_RETENTION_DAYS` are purged daily; `wal_checkpoint(TRUNCATE)` + `VACUUM` run weekly.
* Logs are JSON lines on stderr and contain ids, states and outcomes only.
