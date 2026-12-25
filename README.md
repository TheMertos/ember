# EMBER

**One-time secret links for AI agents.** EMBER is the *outbound* counterpart of SecretFabric: instead of a human pasting a secret into a chat, an agent (over MCP) asks EMBER to hand a secret to a human through a **one-time link**. The human opens the link, presses **Reveal**, sees the secret exactly once, and it is destroyed. The model never needs to see the secret.

> Status: v0.1, local repository. Apache-2.0. Not published.

## What it is / what it is not

* **Is:** a self-hosted Next.js app (recipient page, operator panel, JSON API) plus a headless MCP stdio server sharing one SQLite database. Client-side (WebCrypto) end-to-end encryption, key in the URL fragment, optional passphrase (Argon2id), preview-bot safe, tailnet or public deployment.
* **Is not:** a password manager, a file-sharing service, a way to protect against a malicious recipient or a compromised EMBER host. See [THREAT_MODEL.md](THREAT_MODEL.md) (including the explicit *not protected* list) and [SPEC.md](SPEC.md) for the reasoning.

## How it works (one paragraph)

`secret_link_create` takes a **reference** to the secret (a file in an allowlisted directory, an allowed env var, a SecretFabric resource field, or `generate`). The server process reads it, encrypts it with AES-256-GCM under a random 256-bit key and stores only the ciphertext. The key travels in the link **fragment** (`https://base/s/<id>#1.<key>`), which browsers never send to servers. `GET /s/<id>` shows a generic page and never consumes anything (so Telegram/WhatsApp/Slack previews are harmless); only an explicit `POST` after the user clicks *Reveal* consumes the link, atomically, exactly once. With a passphrase, neither link nor passphrase alone opens the secret.

## Quick start (local, 2 minutes)

```bash
yarn install
cp .env.example .env            # EMBER_MODE=local, EMBER_BASE_URL=http://localhost:4300, EMBER_MASTER_KEY=$(openssl rand -hex 32)
yarn db:migrate                 # prisma migrate deploy (SQLite, ./data/ember.sqlite)
yarn build
PORT=4300 HOSTNAME=127.0.0.1 yarn start
# first run prints:  one-time setup token: ...   -> open http://localhost:4300/panel/setup
```

### Tailscale mode (private, recommended)

```bash
# .env: EMBER_MODE=tailscale, EMBER_BASE_URL=https://<host>.<tailnet>.ts.net:8450, PORT=4300, HOSTNAME=127.0.0.1
systemctl --user enable --now ember.service                       # deploy/ember.service
tailscale serve --bg --https=8450 http://127.0.0.1:4300           # tailnet only, never Funnel
tailscale serve status                                            # check the port was free first; never `serve reset`
```

### Public mode (open domain)

```bash
# .env: EMBER_MODE=public, EMBER_BASE_URL=https://ember.example.org, EMBER_BEHIND_PROXY=true, EMBER_TRUSTED_PROXIES=127.0.0.1
# your reverse proxy (Caddy/nginx) terminates TLS and forwards to 127.0.0.1:4300 and sets X-Forwarded-For
# The panel is OFF in public mode unless EMBER_PANEL_ENABLED=true.
```
EMBER refuses to start in `public` mode without `EMBER_BEHIND_PROXY=true` and `EMBER_TRUSTED_PROXIES`. More in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) (systemd, Docker, tailnet vs public).

## Register with Hermes (MCP, stdio)

```bash
yarn build && yarn build:mcp
hermes mcp add ember \
  --env EMBER_MODE=tailscale EMBER_BASE_URL=https://<host>.<tailnet>.ts.net:8450 \
        EMBER_DB_PATH=/root/.local/share/ember/ember.sqlite EMBER_SOURCE_DIRS=/root/ember-handoff \
  --command node --args /root/projects/ember/bin/ember-mcp
hermes mcp test ember     # expect 5 tools; start a new session afterwards
```
The MCP process needs the same `EMBER_DB_PATH`/`EMBER_BASE_URL`/policy variables as the web process and the same OS user. It does **not** need the web server to be running. The MCP process does not need `EMBER_MASTER_KEY`; keep that and any token (SecretFabric) out of `config.yaml` where you can, and use `EMBER_SRC_*` variables only for values you accept to expose through the `env` source.

### Tools

| tool | purpose |
|---|---|
| `secret_link_create` | create a link from a `source` reference; optional `passphrase`, `ttl_seconds`, `max_attempts` |
| `secret_link_status` | state of one link (`pending/viewed/expired/revoked/burned`), `viewed_at`, attempts |
| `secret_link_list` | newest-first list, metadata only |
| `secret_link_revoke` | destroy a pending link (idempotent) |
| `health` | database + non-secret config summary |

`source` is one of `{type:"file",path,as?}`, `{type:"env",name}`, `{type:"secretfabric",resource,field}`, `{type:"generate",kind?,length?,charset?}`, `{type:"literal",value}` (disabled by default). Tool results never contain the secret. They do contain the link, so do not open it yourself.

## Telegram / WhatsApp / Slack note

These apps fetch links for previews. EMBER's `GET /s/<id>` never consumes and shows the same generic page for every id, without Open Graph data, so previews do nothing. A *JavaScript-executing* security scanner that also **clicks Reveal** would consume the link; use a passphrase (delivered through another channel) for anything valuable.

## Configuration reference

All variables are read once at start (a bad value stops the process). Defaults in parentheses. `.env.example` has the same list with comments.

| variable | meaning |
|---|---|
| `EMBER_MODE` (required) | `local` (loopback http, dev/test), `tailscale` (https), `public` (https behind your proxy) |
| `EMBER_BASE_URL` (required) | https origin used in links; the only source of link hosts |
| `EMBER_MASTER_KEY` | 64 hex chars; encrypts the operator TOTP secret; required while the panel is enabled |
| `EMBER_DB_PATH` (`./data/ember.sqlite`) | SQLite file; absolute recommended |
| `EMBER_PANEL_ENABLED` (true; false in public) | operator panel and `/api/panel/*` |
| `EMBER_BEHIND_PROXY`, `EMBER_TRUSTED_PROXIES` | mandatory in public mode; comma list of IPs/CIDRs |
| `EMBER_MAX_SECRET_BYTES` (65536) | per-secret limit, 16..1048576 |
| `EMBER_DEFAULT_TTL_SECONDS` (86400), `EMBER_MAX_TTL_SECONDS` (604800) | link lifetime |
| `EMBER_MAX_ATTEMPTS` (5) | wrong passphrase attempts before destruction |
| `EMBER_MAX_ACTIVE_LINKS` (50), `EMBER_MAX_CREATES_PER_HOUR` (30) | create limits (DB-derived, hold across processes) |
| `EMBER_REVEAL_RATE_PER_MIN` (30) | per-IP rate limit on reveal |
| `EMBER_ALLOW_LITERAL_VALUES` (false) | allows `source.type=literal`; the secret then passes through model context and chat history |
| `EMBER_REQUIRE_APPROVAL` (false) | creates need an operator approval in the panel (set it in both processes) |
| `EMBER_SOURCE_DIRS` (none) | colon-separated absolute dirs for `file` sources (regular files, 0600/0400, owned by the server user, no symlinks) |
| `EMBER_ENV_SOURCE_PREFIXES` (`EMBER_SRC_`) | name prefixes readable by `env` sources |
| `SECRET_FABRIC_URL`, `SECRET_FABRIC_API_TOKEN`, `EMBER_SF_PRINCIPAL` (`ember`), `EMBER_SF_RESOURCE_ALLOWLIST` (empty = disabled) | scoped resolve; purpose = resource name |
| `EMBER_PASSPHRASE_DIR` (`<db dir>/passphrases`) | where `passphrase_delivery: "file"` writes 0600 files |
| `EMBER_RETENTION_DAYS` (30) | terminal links and audit rows older than this are purged |
| `EMBER_LOG_LEVEL` (info) | structured JSON logs on stderr |

## Commands

```bash
yarn lint && yarn typecheck && yarn test   # eslint (+security), tsc, vitest (serial)
yarn build && yarn e2e                     # standalone build, Playwright on the built server
yarn audit:deps && yarn license-check && yarn sbom
yarn admin reset-operator                  # lost TOTP/password: removes the operator, prints a new setup token
```

## Limitations (honest list)

* Single operator, password + TOTP; no passkeys yet. Recovery needs shell access (`yarn admin reset-operator`).
* A compromised or malicious EMBER host can serve modified JavaScript and steal keys (the standard limit of browser-side E2EE). Server-created (MCP) links are encrypted by the server process, which sees the plaintext transiently in memory.
* The agent sees the link (including its key). It can consume it; that is visible in the audit log but not prevented.
* Labels are plaintext metadata. Never put a secret in a label.
* Rate limits for reveal/login are per process (in memory) + DB-backed lockout; client IP comes from `X-Forwarded-For`, so the app must only be reachable through your proxy (loopback bind).
* Argon2id runs in WASM in the browser (64 MiB). Very old mobile browsers may be slow or fail to allocate.
* No native TLS: public mode requires a reverse proxy.
* SQLite `secure_delete` and WAL truncation reduce, but cannot guarantee, forensic erasure on copy-on-write filesystems or SSDs. Ciphertext only is ever stored for links; the key is never on the server.
* Not audited by a third party.

## License

Apache-2.0, see [LICENSE](LICENSE).
