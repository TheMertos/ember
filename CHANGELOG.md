# Changelog

All notable changes to this project are documented here. Format: Keep a Changelog; versioning: SemVer.

## [0.1.0] - unreleased

### Added
* One-time secret links with a 256-bit key in the URL fragment, AES-256-GCM envelope with id/mode/expiry as AAD, padding buckets.
* Passphrase mode (Argon2id 64 MiB, HKDF; link key and passphrase both required), attempt limit with destruction.
* Atomic single-statement consume, uniform responses, preview-bot safe `GET`.
* Secret by reference: allowlisted files (0600/0400, no symlink escape), env prefixes, SecretFabric scoped resolve, generator; literal values opt-in.
* Headless MCP stdio server: `secret_link_create/status/list/revoke`, `health`; optional operator-approved creation.
* Operator panel (Mantine, en/de/tr, light/dark): password + TOTP, first-run setup token, CSRF, throttling, client-side encryption, audit and settings views.
* Next.js 16 standalone build with nonce CSP and mandatory security headers; Dockerfile, compose file, systemd user unit.
* Vitest (incl. fast-check fuzzing), Playwright end-to-end on the built server, canary scan for secrets at rest.
