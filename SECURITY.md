# Security policy

EMBER handles secrets. Please report vulnerabilities privately; do not open a public issue.

* Contact: info@mertyagci.de (subject `EMBER security`). A PGP key will be published with the first public release.
* Include: version/commit, mode (`local|tailscale|public`), reproduction steps, impact. Do **not** send real secrets.
* Expect an acknowledgement within 7 days and a fix or mitigation plan within 30 days for confirmed issues.
* Supported: the latest release / `main` only (pre-1.0).

Scope notes: the design, its accepted risks and the explicit *not protected* list are in [THREAT_MODEL.md](THREAT_MODEL.md). Issues that are documented there as accepted residual risk (e.g. a malicious EMBER operator serving altered JavaScript, a recipient screenshotting the secret) are not vulnerabilities, but corrections to the threat model are welcome.

Hardening checklist for operators: keep `EMBER_ALLOW_LITERAL_VALUES=false`, keep `EMBER_SOURCE_DIRS`/`EMBER_ENV_SOURCE_PREFIXES`/`EMBER_SF_RESOURCE_ALLOWLIST` narrow, use passphrases for valuable secrets and send them over a different channel, bind the app to loopback, keep the panel off in public mode unless you need it, protect `ember.env` (0600) and the data directory (0700).
