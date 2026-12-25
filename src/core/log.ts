// Structured JSON logs to stderr (stdout belongs to JSON-RPC in the MCP process).
// Field allowlist: only primitives of known-safe keys are emitted. Never pass request bodies,
// secrets, passphrases, proofs, fragments, tokens or full URLs.
const SAFE_KEYS = new Set(["id", "linkId", "action", "outcome", "kind", "mode", "state", "status", "count", "ms", "port", "version", "actor", "reason", "code", "tool", "route", "method", "ip", "label", "n"]);
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;
type Level = keyof typeof LEVELS;

export function log(level: Level, msg: string, fields: Record<string, string | number | boolean | null | undefined> = {}): void {
  const min = LEVELS[(process.env.EMBER_LOG_LEVEL as Level) in LEVELS ? (process.env.EMBER_LOG_LEVEL as Level) : "info"];
  if (LEVELS[level] < min) return;
  const out: Record<string, unknown> = { ts: new Date().toISOString(), level, msg };
  for (const [k, v] of Object.entries(fields)) {
    if (!SAFE_KEYS.has(k)) continue;
    if (typeof v === "string") out[k] = v.length > 120 ? v.slice(0, 120) : v;
    else if (v === null || typeof v === "number" || typeof v === "boolean") out[k] = v;
  }
  process.stderr.write(JSON.stringify(out) + "\n");
}
