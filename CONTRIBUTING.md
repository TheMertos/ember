# Contributing

* Package manager: **Yarn classic** (`yarn install --frozen-lockfile`). Node >= 24.7 (Node 26 tested). Native `better-sqlite3` is pinned through `resolutions` so the Prisma adapter and the app share one build.
* Work test-first. Core logic lives in `src/core` (no Next imports); routes in `src/app/api`; UI in `src/components`.
* Gates before every PR (all must exit 0): `yarn lint`, `yarn typecheck`, `yarn test` (vitest, serial: tests share real SQLite files), `yarn build`, `yarn e2e`, `yarn audit:deps`, `yarn license-check`.
* Security-relevant rules: no secret, passphrase, proof, fragment key or token in logs, audit rows, error messages, or React state; no new network requests at runtime (no CDNs, fonts, telemetry); no hand-rolled crypto (WebCrypto, `node:crypto`, `hash-wasm`, `otpauth` only); every state transition stays a single SQL statement; new routes must pass the header test in `e2e/ember.spec.ts`.
* Conventional commits (`feat:`, `fix:`, `test:`, `docs:`, `chore:`). Sign off with your real identity.
* Schema changes: edit `prisma/schema.prisma`, run `yarn prisma migrate dev --name <name>`, commit the migration. Relative `DATABASE_URL` resolves against the project root in both CLI and runtime.
