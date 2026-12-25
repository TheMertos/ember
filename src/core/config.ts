import { z } from "zod";
import path from "node:path";
import { BlockList, isIP } from "node:net";
import { resolveDbPath } from "./dburl";

const bool = z
  .enum(["true", "false", "1", "0", ""])
  .optional()
  .transform((v) => (v === undefined || v === "" ? undefined : v === "true" || v === "1"));
const int = (def: number, min: number, max: number) =>
  z.string().optional().transform((v, ctx) => {
    if (v === undefined || v === "") return def;
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) {
      ctx.addIssue({ code: "custom", message: `must be an integer in ${min}..${max}` });
      return z.NEVER;
    }
    return n;
  });
const list = (sep: string) => z.string().optional().transform((v) => (v ?? "").split(sep).map((s) => s.trim()).filter(Boolean));

const Env = z.object({
  EMBER_MODE: z.enum(["local", "tailscale", "public"]),
  EMBER_BASE_URL: z.string().url(),
  EMBER_DB_PATH: z.string().optional(),
  EMBER_MASTER_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, "must be 64 hex chars (openssl rand -hex 32)").optional(),
  EMBER_MAX_SECRET_BYTES: int(65536, 16, 1048576),
  EMBER_DEFAULT_TTL_SECONDS: int(86400, 60, 2592000),
  EMBER_MAX_TTL_SECONDS: int(604800, 60, 2592000),
  EMBER_MAX_ATTEMPTS: int(5, 1, 10),
  EMBER_MAX_ACTIVE_LINKS: int(50, 1, 10000),
  EMBER_MAX_CREATES_PER_HOUR: int(30, 1, 10000),
  EMBER_ALLOW_LITERAL_VALUES: bool,
  EMBER_REQUIRE_APPROVAL: bool,
  EMBER_SOURCE_DIRS: list(":"),
  EMBER_ENV_SOURCE_PREFIXES: list(","),
  EMBER_PASSPHRASE_DIR: z.string().optional(),
  SECRET_FABRIC_URL: z.string().url().optional().or(z.literal("")),
  SECRET_FABRIC_API_TOKEN: z.string().optional(),
  EMBER_SF_PRINCIPAL: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/).optional(),
  EMBER_SF_RESOURCE_ALLOWLIST: list(","),
  EMBER_PANEL_ENABLED: bool,
  EMBER_BEHIND_PROXY: bool,
  EMBER_TRUSTED_PROXIES: list(","),
  EMBER_RETENTION_DAYS: int(30, 1, 3650),
  EMBER_REVEAL_RATE_PER_MIN: int(30, 1, 10000),
});

export type Config = {
  mode: "local" | "tailscale" | "public";
  baseUrl: string;
  dbPath: string;
  masterKey: Buffer | null;
  maxSecretBytes: number;
  defaultTtl: number;
  maxTtl: number;
  maxAttempts: number;
  maxActiveLinks: number;
  maxCreatesPerHour: number;
  allowLiteralValues: boolean;
  requireApproval: boolean;
  sourceDirs: string[];
  envSourcePrefixes: string[];
  passphraseDir: string;
  secretFabric: { url: string; token: string; principal: string; allowlist: string[] } | null;
  panelEnabled: boolean;
  behindProxy: boolean;
  trustedProxies: string[];
  retentionDays: number;
  revealRatePerMin: number;
};

export class ConfigError extends Error {}

function isLoopbackHost(h: string) {
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]";
}

export function loadConfig(env: Record<string, string | undefined> = process.env, opts: { requireMasterKey?: boolean } = {}): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  }
  const e = parsed.data;
  const url = new URL(e.EMBER_BASE_URL);
  if (url.pathname !== "/" || url.search || url.hash || url.username) throw new ConfigError("EMBER_BASE_URL must be a bare origin (no path, query, fragment, credentials)");
  const https = url.protocol === "https:";
  if (e.EMBER_MODE === "local") {
    if (!isLoopbackHost(url.hostname)) throw new ConfigError("mode=local requires a loopback EMBER_BASE_URL (localhost/127.0.0.1)");
  } else if (!https) {
    throw new ConfigError(`mode=${e.EMBER_MODE} requires an https EMBER_BASE_URL`);
  }
  const behindProxy = e.EMBER_BEHIND_PROXY ?? false;
  if (e.EMBER_MODE === "public" && !behindProxy) {
    throw new ConfigError("mode=public refuses to start without EMBER_BEHIND_PROXY=true (TLS is terminated by your reverse proxy; the built-in server speaks plain HTTP)");
  }
  if (e.EMBER_MODE === "public" && e.EMBER_TRUSTED_PROXIES.length === 0) {
    throw new ConfigError("mode=public requires EMBER_TRUSTED_PROXIES (comma separated IPs/CIDRs of the reverse proxy)");
  }
  for (const p of e.EMBER_TRUSTED_PROXIES) {
    const [addr] = p.split("/");
    if (!isIP(addr)) throw new ConfigError(`EMBER_TRUSTED_PROXIES: invalid entry ${p}`);
  }
  if (e.EMBER_MAX_TTL_SECONDS < e.EMBER_DEFAULT_TTL_SECONDS) throw new ConfigError("EMBER_MAX_TTL_SECONDS must be >= EMBER_DEFAULT_TTL_SECONDS");
  const panelEnabled = e.EMBER_PANEL_ENABLED ?? e.EMBER_MODE !== "public";
  if ((opts.requireMasterKey ?? true) && panelEnabled && !e.EMBER_MASTER_KEY) throw new ConfigError("EMBER_MASTER_KEY is required when the panel is enabled");
  for (const d of e.EMBER_SOURCE_DIRS) if (!path.isAbsolute(d)) throw new ConfigError("EMBER_SOURCE_DIRS entries must be absolute paths");
  const dbPath = resolveDbPath(e.EMBER_DB_PATH ?? "./data/ember.sqlite");
  const sfUrl = e.SECRET_FABRIC_URL || "";
  if (sfUrl && !e.SECRET_FABRIC_API_TOKEN) throw new ConfigError("SECRET_FABRIC_API_TOKEN is required when SECRET_FABRIC_URL is set");
  return {
    mode: e.EMBER_MODE,
    baseUrl: url.origin,
    dbPath,
    masterKey: e.EMBER_MASTER_KEY ? Buffer.from(e.EMBER_MASTER_KEY, "hex") : null,
    maxSecretBytes: e.EMBER_MAX_SECRET_BYTES,
    defaultTtl: e.EMBER_DEFAULT_TTL_SECONDS,
    maxTtl: e.EMBER_MAX_TTL_SECONDS,
    maxAttempts: e.EMBER_MAX_ATTEMPTS,
    maxActiveLinks: e.EMBER_MAX_ACTIVE_LINKS,
    maxCreatesPerHour: e.EMBER_MAX_CREATES_PER_HOUR,
    allowLiteralValues: e.EMBER_ALLOW_LITERAL_VALUES ?? false,
    requireApproval: e.EMBER_REQUIRE_APPROVAL ?? false,
    sourceDirs: e.EMBER_SOURCE_DIRS,
    envSourcePrefixes: e.EMBER_ENV_SOURCE_PREFIXES.length ? e.EMBER_ENV_SOURCE_PREFIXES : ["EMBER_SRC_"],
    passphraseDir: e.EMBER_PASSPHRASE_DIR ? path.resolve(e.EMBER_PASSPHRASE_DIR) : path.join(path.dirname(dbPath), "passphrases"),
    secretFabric: sfUrl ? { url: sfUrl.replace(/\/+$/, ""), token: e.SECRET_FABRIC_API_TOKEN!, principal: e.EMBER_SF_PRINCIPAL ?? "ember", allowlist: e.EMBER_SF_RESOURCE_ALLOWLIST } : null,
    panelEnabled,
    behindProxy,
    trustedProxies: e.EMBER_TRUSTED_PROXIES,
    retentionDays: e.EMBER_RETENTION_DAYS,
    revealRatePerMin: e.EMBER_REVEAL_RATE_PER_MIN,
  };
}

/** Read-only, secret-free view of the effective configuration (panel + MCP health). */
export function publicConfigView(c: Config) {
  return {
    mode: c.mode,
    baseUrl: c.baseUrl,
    maxSecretBytes: c.maxSecretBytes,
    defaultTtlSeconds: c.defaultTtl,
    maxTtlSeconds: c.maxTtl,
    maxAttempts: c.maxAttempts,
    maxActiveLinks: c.maxActiveLinks,
    maxCreatesPerHour: c.maxCreatesPerHour,
    allowLiteralValues: c.allowLiteralValues,
    requireApproval: c.requireApproval,
    sourceDirs: c.sourceDirs.length,
    envSourcePrefixes: c.envSourcePrefixes,
    secretFabricEnabled: c.secretFabric !== null,
    secretFabricAllowlist: c.secretFabric?.allowlist.length ?? 0,
    panelEnabled: c.panelEnabled,
    behindProxy: c.behindProxy,
    trustedProxies: c.trustedProxies.length,
    retentionDays: c.retentionDays,
    revealRatePerMin: c.revealRatePerMin,
  };
}

export function isTrustedProxy(c: Config, ip: string): boolean {
  if (!c.trustedProxies.length) return false;
  const bl = new BlockList();
  for (const p of c.trustedProxies) {
    const [addr, bits] = p.split("/");
    const fam = isIP(addr) === 6 ? "ipv6" : "ipv4";
    if (bits) bl.addSubnet(addr, Number(bits), fam);
    else bl.addAddress(addr, fam);
  }
  const clean = ip.replace(/^::ffff:/, "");
  const fam = isIP(clean) === 6 ? "ipv6" : "ipv4";
  return isIP(clean) !== 0 && bl.check(clean, fam);
}
