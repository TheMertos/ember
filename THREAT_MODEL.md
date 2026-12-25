# EMBER — Threat model

Assets: (A1) the secret plaintext; (A2) the link fragment key and passphrase; (A3) operator session/credentials; (A4) availability of one-time semantics (a secret must be readable exactly once by the intended human).

Trust boundaries: agent host (MCP process, source files, env) · EMBER server + SQLite · transport · recipient browser · chat channel carrying the link.

## Adversaries

| # | Adversary | Capability | Mitigation | Residual risk |
|---|---|---|---|---|
| T1 | **Link thief** (reads the chat, shoulder-surfs, forwarded link) | has `/s/<id>#key` | one-time: first successful reveal wins; optional passphrase via a *different* channel; short TTL (default 24 h, max 7 d); attempts limited (5 → burn); audit/`viewed_at` lets the sender notice that the link was used by someone else (the intended human's reveal then fails) | if the thief reveals first and no passphrase is set, the thief wins. Use a passphrase for anything valuable. |
| T2 | **Preview bot** (Telegram/WhatsApp/Slack unfurl, email scanners, AV) | issues `GET`/`HEAD` on the link; cannot run JS reliably; never sees the fragment | `GET /s/<id>` is generic, never consumes, no per-id OG data, noindex; consumption needs `POST` with same-origin `Origin` after a click; unknown/used/expired ids return the same page | a bot that executes JS *and* clicks Reveal (headless security scanner) would consume. A passphrase prevents that. Documented in README. |
| T3 | **DB thief** (backup, disk image, SQL injection read) | has the SQLite file incl. WAL | ciphertext only; key lives in the URL fragment (never stored); passphrase mode adds Argon2id-derived material; verifier = `SHA-256(proof)` where `proof` depends on the 256-bit link key → useless for offline passphrase guessing without the link; `secure_delete`, consumed blobs deleted, expired ones wiped; labels are plaintext metadata (documented — never put secrets in labels) | metadata (ids, labels, kinds, timestamps, sizes within padding buckets) is visible |
| T3b | **DB thief + link** | both | plain mode: secret opens (equivalent to the link thief). Passphrase mode: offline Argon2id (64 MiB, t=3) guessing per candidate | weak passphrases fall; hence generated passphrases by default |
| T4 | **Curious operator / server admin** | root on the EMBER host, reads memory, DB, logs; modifies code | cannot decrypt stored links (no fragment); **can** serve modified JavaScript to the recipient and steal the key (the standard weakness of browser-side E2EE). Server-created links (MCP) are encrypted by the server process, which sees plaintext in memory transiently. | A malicious or compromised operator of the EMBER host is **not** defended against. Run it on a host you trust; self-hosting is the point. |
| T5 | **Malicious recipient** | legitimately reveals, then leaks | out of scope; one-time only limits *re-reads*, not copies | NOT protected: copy/screenshot/forwarding by the recipient |
| T6 | **Compromised browser/extension** | reads DOM, fragment, keystrokes | page loads no third-party code; strict CSP; secret rendered into the DOM only after click; fragment stripped from the URL after read; `Referrer-Policy: no-referrer` | a malicious extension sees everything the user sees. NOT protected. |
| T7 | **MITM** | active network attacker | HTTPS required (tailscale/public modes refuse non-https base URLs); HSTS; the fragment is not sent even over a downgraded connection but the attacker could then inject script → TLS is mandatory; AAD binds id/mode/expiry | a CA compromise / user ignoring cert warnings |
| T8 | **Timing / oracle** | measures responses, probes ids | 128-bit ids; unknown/expired/used/revoked → identical 404 body and headers; verifier comparison is a SQL equality over a hash of a 256-bit value; login: identical error for wrong password / wrong TOTP / unknown state, Argon2 verification always run | wrong-passphrase answers differ (`wrong_passphrase`) by design but only for a valid id |
| T9 | **DoS** | floods reveal/login/create | per-IP + global rate limits on reveal and login; lockout; max body size (`EMBER_MAX_SECRET_BYTES` + overhead); max active links; unknown-id attempts are not written to the audit log (no log flooding); wrong-passphrase burn can be triggered by anyone *holding the link* — they could destroy a secret (availability only); the sender can create a new link | a link holder can always burn/consume. Panel lockout is global-soft, so an attacker can lock the operator out for 15 min (the secret links keep working) |
| T10 | **Supply chain** | malicious dependency or build | few direct dependencies (Next, React, Mantine, Prisma, better-sqlite3, hash-wasm, otpauth, qrcode, MCP SDK, zod); lockfile; `yarn audit`; license check; CycloneDX SBOM; no postinstall scripts we author; no runtime network requests (no telemetry, no fonts, no CDN); Docker non-root, read-only rootfs | transitive packages; WASM blob in `hash-wasm` runs in recipient browsers — pin and review on upgrade |
| T11 | **Compromised agent / prompt injection** | the model is tricked into asking for a link to a sensitive file or env var | **source by reference with allowlists** (directories, env prefixes, SecretFabric resources); mode 0600 check; symlink escape refused; `require_approval` lets a human approve each create in the panel; literal values off by default; rate limit and max active links | the agent can still hand the human any secret *within the allowlists*. Keep allowlists narrow. |

## Explicitly NOT protected

* The recipient's screen, screenshots, clipboard history, shared screen sessions, password-manager sync of copied text.
* A compromised agent host: whoever can read the source file/env/SecretFabric token (or read the MCP process memory) sees the secret before EMBER does.
* A malicious EMBER server operator serving altered JavaScript (T4).
* Browser extensions or malware on the recipient's device (T6).
* Metadata: ids, labels, sizes (bucketed), timestamps, who used the panel.
* The link plus the passphrase delivered in the *same* message (then it is single-factor); the `passphrase_delivery: "return"` option puts the passphrase into the model's context and chat history.
* The agent seeing the **link** (including fragment key) — the agent could open and consume it. That is visible in the audit log, but it is not prevented.
* Literal values (`allow_literal_values=true`) — those pass through the model.

## Security invariants (each has a test)

1. No response body, log line, DB column or audit record contains secret plaintext, passphrase or fragment key. (canary test)
2. `GET`/`HEAD` on any `/s/*` URL leaves state unchanged and returns the same body for any id.
3. N parallel reveal POSTs → exactly one 200.
4. Wrong proof N times → ciphertext deleted.
5. Every route returns the mandated headers; scripts never need `'unsafe-inline'`.
6. Links are built only from `EMBER_BASE_URL`.
7. Source files outside the allowlist, with loose modes, or via symlink escape are refused.
