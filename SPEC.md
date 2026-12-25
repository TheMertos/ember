# EMBER — Specification (v0.1)

EMBER is the **outbound** counterpart of SecretFabric. SecretFabric lets a human hand a secret *to* an agent through a one-time claim form. EMBER lets an agent hand a secret *to a human* through a one-time link, so that the secret is never pasted into a chat and never enters the model's context.

Status: design decisions below are binding for v0.1. Anything marked **[challenge]** is a place where the original brief was tightened for safety.

## 1. Components

```
                        ┌────────────────────────────────────────────┐
 Agent ──MCP stdio──►   │ bin/ember-mcp  (separate headless process) │
                        │   src/mcp  ──►  src/core  ──►  SQLite WAL  │
                        └────────────────────────────────────────────┘
                                                             ▲
 Human browser ──HTTPS──► Next.js standalone server           │
   /s/<id>#<key>   recipient page (WebCrypto decrypt)         │
   /panel          operator panel (client-side encrypt)       │
   /api/*          route handlers ──► src/core ───────────────┘
```

* **One repo, one Next.js 16 app** (App Router, TypeScript, `output: 'standalone'`, telemetry off, no external fonts/scripts/requests; Mantine ships system fonts).
* **`src/core`** — shared library, no Next imports: envelope (WebCrypto only), link/fragment parser, config, store (Prisma 7 + better-sqlite3 adapter), policy (limits, states), source resolvers, audit, auth primitives. Used by route handlers *and* the MCP process.
* **MCP entrypoint** — stdio only, built by esbuild to `dist/mcp.mjs`, launched via `bin/ember-mcp`.

### Decision D1: MCP talks to SQLite through the core library, not through the HTTP API

Reasons: (a) the MCP process must work for create/status/revoke without the web server up; (b) an HTTP API on loopback would need a second credential (agent→API token) that could leak into logs/config, and gives the agent a network path to the operator surface; (c) both processes use SQLite in WAL mode with `busy_timeout`; all state transitions are single SQL statements, so two writers are safe. Cost: both processes need the same `EMBER_DB_PATH` and `EMBER_*` config and must be run as the same OS user. The DB file is mode 0600 inside a 0700 directory.

## 2. Link design

`https://<EMBER_BASE_URL>/s/<id>#<fragment>`

* `id` — 128 random bits, base64url (22 chars). Not secret-equivalent but unguessable.
* `fragment` is never sent to the server and never logged (browsers do not transmit it; the recipient page strips it with `history.replaceState` after reading it):
  * `1.<key>` — plain. `key` = 256 random bits, base64url (43 chars).
  * `2.<key>.<salt>` — passphrase-protected. `salt` = 128 random bits, base64url (22 chars).
  The fragment grammar is strict (see `src/core/link.ts`); the mode tag also tells the page whether to ask for a passphrase, **so the server needs no per-id "info" endpoint** (that would be an existence oracle).
* The server stores only: AES-256-GCM `nonce‖ciphertext‖tag`, metadata, and (passphrase mode) `SHA-256(proof)`.

### 2.1 Envelope (`src/core/envelope.ts`, WebCrypto only — the same module runs in Node and in the browser)

```
ikm      = linkKey                                    (plain)
ikm      = linkKey ‖ Argon2id(passphrase, salt, m=64 MiB, t=3, p=1, len=32)   (passphrase)
encKey   = HKDF-SHA256(ikm, salt = id bytes, info = "ember/v1/enc",   32)
proof    = HKDF-SHA256(ikm, salt = id bytes, info = "ember/v1/proof", 32)   (passphrase only)
verifier = SHA-256(proof)                                                    (stored server side)
AAD      = "ember/v1\n" + id + "\n" + mode + "\n" + expiresAtUnixSeconds
cipher   = AES-256-GCM(encKey, nonce 96-bit random, plaintext = padded record, AAD)
```

* Plaintext record: `[version u8][kind u8: 0 text, 1 file][nameLen u16][name][dataLen u32][data][zero padding to a size bucket]`. Padding hides the exact length (buckets: 256 B, then ×2 … up to the max size).
* AAD binds ciphertext to `id`, `mode` and `expiresAt`: a malicious server cannot move a ciphertext to another id or extend its life without breaking authentication.
* No hand-rolled primitives: AES-GCM, HKDF, SHA-256, CSPRNG come from WebCrypto; Argon2id from `hash-wasm` (WASM, MIT, audited-by-use, identical in Node and browser). A test compares `hash-wasm` against Node's built-in `crypto.argon2` (known-answer cross-check) and the whole envelope against an independent `node:crypto` implementation.

### 2.2 Passphrase mode — why this shape

* **Neither link nor passphrase alone opens the secret**: `encKey` and `proof` depend on both `linkKey` (256 bit) and the Argon2id output.
* **The passphrase never leaves the browser**; the server receives only `proof`, derived from `linkKey ‖ argon2(passphrase)`.
* **The verifier is not an offline-guessing oracle for a DB thief**: the DB thief lacks `linkKey` (256 bit), so `SHA-256(proof)` cannot be tested against passphrase guesses. A thief with DB **and** link can guess offline with or without the verifier (the AES-GCM tag is an equally good oracle), at one Argon2id evaluation (64 MiB, ~0.3–1 s) per guess. This is the accepted residual risk (THREAT_MODEL T3/T4): use a generated passphrase (the default of the MCP tool) and deliver it through a different channel than the link.
* **Attempt limit** (default 5, configurable 1–10, per-link `max_attempts`): each wrong proof atomically increments `attempts`; at the limit the ciphertext is destroyed (`burned`). Because the proof binds the link key, attempts without the full link cannot even be *counted* as guesses at the passphrase.
* Verifier comparison is in SQL on the full 256-bit hash (not a secret-dependent branch in JS); the stored value is a hash of a 256-bit value, so timing leaks nothing useful.

### 2.3 One-time semantics and preview bots

* `GET /s/<id>` (and `HEAD`) **never consume** and are identical for every id: a static, generic page (no per-id Open Graph, `noindex`, `nosniff`). Telegram/WhatsApp/Slack unfurlers therefore see a generic page and burn nothing.
* Consumption is only `POST /api/s/<id>/reveal` with a JSON body, same-origin `Origin` required, after the human clicks **Reveal**.
* Atomic consume = **one SQL statement**:

  ```sql
  DELETE FROM SecretBlob WHERE id = :id AND EXISTS (
    SELECT 1 FROM Link WHERE id = :id AND state = 'pending' AND expiresAt > :now
      AND attempts < maxAttempts AND (verifier IS NULL OR verifier = :verifier))
  RETURNING nonceCiphertext
  ```
  Exactly one of N parallel POSTs gets a row back (SQLite serialises writers); the row is physically deleted (`PRAGMA secure_delete=ON` zeroes the freed pages; WAL is checkpointed/truncated by the purge job). Afterwards the link row is marked `viewed`. A crash between the two leaves `pending` + no blob: reported as unavailable (**fail closed**, secret lost rather than readable twice).
* Ciphertext lives in its own table (`SecretBlob`) so the consume statement is the only reader and listings/audit never touch it.
* **Uniform response**: unknown / expired / consumed / revoked / burned → HTTP 404 `{"error":"unavailable"}`, same body, same headers. The only distinct answer is `403 wrong_passphrase` with `remaining`, which is only reachable by someone who already knows a valid id (128 bit). **[challenge]** Distinct "already used" UX is deliberately *not* offered: the page says "unavailable: used, expired or revoked".

### 2.4 Size and kinds

Text and small files: default max 64 KiB plaintext (`EMBER_MAX_SECRET_BYTES`, hard cap 1 MiB). Larger → rejected before encryption.

## 3. Secret by reference (the model never sees the secret)

`secret_link_create` accepts a `source` object — never the secret itself:

| `source.type` | meaning | guard rails |
|---|---|---|
| `file` | `{path, as?: "text"\|"file"}` | path must resolve (`realpath`) inside an operator-configured directory (`EMBER_SOURCE_DIRS`); the opened file (via `O_NOFOLLOW` + `fstat` on the descriptor, no TOCTOU) must be a regular file, owned by the server user, mode `0600`/`0400` (no group/other bits), ≤ max size. Symlink escape → refused. |
| `env` | `{name}` | name must start with a prefix from `EMBER_ENV_SOURCE_PREFIXES` (default `EMBER_SRC_`). **[challenge]** an unrestricted env source would let the agent exfiltrate `EMBER_*` internals, `PATH`, API tokens of the server process. |
| `secretfabric` | `{resource, field}` | scoped resolve against SecretFabric `/api/resolve` (`resourceName = purpose = resource`, `fieldPaths=[field]`, Bearer token + `x-hermes-principal`); only if `SECRET_FABRIC_URL` is set **and** the resource name matches `EMBER_SF_RESOURCE_ALLOWLIST` (default empty = disabled). The value is kept in a local variable only, never logged, never returned. |
| `generate` | `{kind: "password"\|"token", length?, charset?}` | CSPRNG with rejection sampling (no modulo bias); length 12–128 (password default 24, token default 32); charsets `alnum`, `alnum_symbols`, `hex`, `base64url`, `digits` (digits requires length ≥ 8). Stored directly; the agent never sees it — the human reads it by opening the link. |
| `literal` | `{value}` | works **only** when `EMBER_ALLOW_LITERAL_VALUES=true` (default **false**). The value then passed through the model's context, tool-call logs and the host's chat transcript; this is exactly the leakage EMBER exists to avoid. |

Passphrase parameter: `passphrase: {type: "generate", length?}` (default: 20 random alphanumeric characters, ~119 bits) or by reference (`file`/`env`/`secretfabric`; `literal` gated like above). Delivery of a generated passphrase: `passphrase_delivery: "return"` (returned **once** in the tool result with a warning that it is now in model context — the human must get it over a different channel) or `"file"` (written to `EMBER_PASSPHRASE_DIR`, mode 0600, `O_EXCL`; the result contains only the path). **[challenge]** "return" defeats the point if the agent forwards both link and passphrase in the same chat message; the tool description says so and the default delivery is `"file"`.

**Tool outputs never contain the secret.** They do contain the link (including the fragment key): anyone holding the link can reveal once. The agent *could* consume it by POSTing; this is visible in the audit log (`viewed_at`) and is the reason passphrase mode exists. Documented limitation.

## 4. MCP surface (stdio)

`secret_link_create`, `secret_link_status`, `secret_link_list`, `secret_link_revoke`, `health`.

* `create` → `{id, url, expires_at, kind, passphrase_required, max_attempts, passphrase?: {delivery, value|path}}` or, with `require_approval`, `{status:"approval_required", approval_id, payload_hash, summary}`.
* `status` → `{id, label, kind, state, created_at, expires_at, viewed_at, attempts}`; never any secret or fragment (the server does not have the fragment).
* `list` → bounded (≤100), filter by state.
* `revoke` → idempotent, wipes the ciphertext.
* `health` → db ok, mode, counts, version, config summary (no secrets).
* **Approval (`EMBER_REQUIRE_APPROVAL=true`)**: step 1 stores a persisted approval (`Approval` table: id, payload SHA-256, expiry 10 min, state `pending`). **[challenge]** The *operator panel* approves it (a human click); an agent-side "second call" alone cannot approve. Step 2: the same `create` call with `approval_id` and the identical payload succeeds only if the approval is `approved`, unexpired and the hash matches; it is consumed in the same transaction (single use). Sources are resolved at step 2, never at preview time.
* Rate limits (DB-derived so they hold across processes): max creates per hour (default 30), max active links (default 50). Audit: ids, label, kind, timestamps, outcome only.
* Nothing but JSON-RPC on stdout; logs to stderr as JSON lines.
* zod ^4 with `@modelcontextprotocol/sdk` (zod 3 OOMs `tsc`).

## 5. Operator panel

Single operator, mobile-first Mantine UI, light/dark, en/de/tr, icon buttons, shared error dialog, confirm dialog for revoke.

### Authentication (decision D2)
* **Password + mandatory TOTP** (RFC 6238 via the `otpauth` library; secret stored AES-256-GCM-encrypted with a key from `EMBER_MASTER_KEY`, 32 bytes hex). Password hashed with `crypto.argon2` (Argon2id, OWASP minimum 19 MiB, t=2, p=1; params stored and sanity-checked on read).
* **No default credentials.** First run: no operator → the server logs a one-time **setup token** (random 256-bit, only its hash persisted, valid until used, regenerated per start while no operator exists). `/panel/setup` takes token + new password (≥ 12 chars) and shows the TOTP secret/QR; the account is activated only after a valid first TOTP code. Lost access: `yarn admin reset-operator` on the host (shell access = trust) removes the operator and issues a new setup token.
* **Why not passkeys in v0.1**: WebAuthn needs a stable RP ID/origin (tailnet name changes would break it) and a verifier library; password+TOTP works on every deployment. Passkey is the roadmap item.
* **Why not "tailnet only"**: tailnet membership is not operator identity (other devices/users on the tailnet, shared nodes).
* Login throttling: failures counted per IP and globally (5 per IP / 20 global per 15 min → 15 min lockout, uniform error, constant work). Sessions: 256-bit random token, only its hash stored; cookie `__Host-ember_session` (`HttpOnly; Secure; SameSite=Strict; Path=/`; `Secure` is dropped only in `local` mode on loopback); 12 h absolute / 30 min idle. CSRF: per-session token in a header (`x-ember-csrf`) **and** strict `Origin` check on every state-changing route.
* In `public` mode the panel is **disabled by default** (`EMBER_PANEL_ENABLED=false`); enabling is an explicit decision.
* UI-created links: encryption happens in the browser with the same envelope module; `POST /api/panel/links` receives ciphertext + metadata only. The panel never shows secrets afterwards (state list only).
* Features: create (text/file, TTL, passphrase with generator, copy link), list (pending/viewed/expired/revoked/burned, viewed_at), revoke (confirm), approvals (when enabled), audit log, read-only effective settings.

## 6. Deployment modes (`EMBER_MODE`)

| mode | base URL | notes |
|---|---|---|
| `local` | `http://localhost:<port>` or `http://127.0.0.1` | dev/test only; no HSTS; refuses non-loopback hosts |
| `tailscale` | `https://<host>.ts.net[:port]` | bind `127.0.0.1`; publish with `tailscale serve --bg --https=<port> http://127.0.0.1:<app-port>`; never Funnel |
| `public` | `https://<domain>` | refuses to start unless `EMBER_BEHIND_PROXY=true` (TLS terminated by your reverse proxy; Next's standalone server does not do TLS) and `EMBER_TRUSTED_PROXIES` is set; sends HSTS; panel off by default |

The base URL comes **only** from `EMBER_BASE_URL`; `Host`/`X-Forwarded-Host` are never used to build links or to authorise origins. Client IP (throttling) = socket address, or the right-most untrusted entry of `X-Forwarded-For` when the peer is in `EMBER_TRUSTED_PROXIES`.

## 7. Headers (every route)

`proxy.ts` sets a per-request nonce CSP: `default-src 'none'; script-src 'self' 'nonce-<n>' 'wasm-unsafe-eval'; style-src 'self' 'nonce-<n>'`… plus `connect-src 'self'; img-src 'self' data:; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'`. Mantine injects inline `style` attributes; these require `style-src-attr 'unsafe-inline'` (attributes cannot carry a nonce) while `style-src-elem` stays nonce-only — scripts never get `'unsafe-inline'`. Also: `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow, noarchive`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, `Permissions-Policy` (all off), HSTS (public + tailscale https). `_next/static` keeps immutable caching (no secrets there) but still gets the non-CSP headers; a test enumerates routes.

## 8. Storage

SQLite via Prisma 7 + `@prisma/adapter-better-sqlite3`; relative `DATABASE_URL`/`EMBER_DB_PATH` resolved relative to `prisma/` exactly as the Prisma CLI does (otherwise CLI and app silently use different files); `PRAGMA journal_mode=WAL, secure_delete=ON, busy_timeout=5000, foreign_keys=ON`. Tables: `Link`, `SecretBlob`, `AuditEvent`, `Operator`, `Session`, `LoginFailure`, `SetupToken`, `Approval`. Overwrite-then-delete on revoke/expire (`zeroblob`), purge job (expire sweep every minute; retention purge of terminal links/audit after `EMBER_RETENTION_DAYS`, default 30; `wal_checkpoint(TRUNCATE)` + `VACUUM` weekly).

## 9. Operations

Dockerfile (multi-stage, non-root uid 10001, read-only rootfs with a data volume + tmpfs, standalone output, MCP bundle included, `HEALTHCHECK`), native systemd user unit (`deploy/ember.service`), `.env.example` with `:?` guards, `/api/health`, structured JSON logs through a field-allowlist logger (no object spreading of request data), canary test that runs every flow with canary secret/passphrase and greps logs, DB, WAL, `.next` build output and caches.

## 10. Non-goals (v0.1)

Multi-user operator, passkeys, HTTP/SSE MCP transport, Funnel/tsnet embedding, email delivery of links, secret versioning, server-side decryption of anything.
