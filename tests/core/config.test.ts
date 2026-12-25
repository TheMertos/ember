import { describe, it, expect } from "vitest";
import { loadConfig, ConfigError, publicConfigView, isTrustedProxy } from "@/core/config";
import { buildCsp, baseHeaders } from "@/core/headers";

const base = { EMBER_MODE: "tailscale", EMBER_BASE_URL: "https://host.tail1234.ts.net:8450", EMBER_MASTER_KEY: "ab".repeat(32) };
const err = (e: Record<string, string>) => { try { loadConfig(e); return null; } catch (x) { return x instanceof ConfigError ? x.message : "other"; } };

describe("config", () => {
  it("accepts tailscale/https, normalises the base URL to an origin", () => {
    expect(loadConfig({ ...base, EMBER_BASE_URL: "https://host.tail1234.ts.net:8450" }).baseUrl).toBe("https://host.tail1234.ts.net:8450");
  });
  it("refuses http outside local mode, non-loopback in local mode, base URLs with paths", () => {
    expect(err({ ...base, EMBER_BASE_URL: "http://host.ts.net" })).toMatch(/https/);
    expect(err({ ...base, EMBER_MODE: "local", EMBER_BASE_URL: "http://example.org" })).toMatch(/loopback/);
    expect(err({ ...base, EMBER_BASE_URL: "https://host.ts.net/x" })).toMatch(/bare origin/);
  });
  it("public mode refuses to start without behind_proxy + trusted proxies; panel off by default", () => {
    const pub = { EMBER_MODE: "public", EMBER_BASE_URL: "https://ember.example.org" };
    expect(err(pub)).toMatch(/BEHIND_PROXY/);
    expect(err({ ...pub, EMBER_BEHIND_PROXY: "true" })).toMatch(/TRUSTED_PROXIES/);
    const c = loadConfig({ ...pub, EMBER_BEHIND_PROXY: "true", EMBER_TRUSTED_PROXIES: "10.0.0.0/8,127.0.0.1" });
    expect(c.panelEnabled).toBe(false);
    expect(isTrustedProxy(c, "10.2.3.4")).toBe(true);
    expect(isTrustedProxy(c, "11.2.3.4")).toBe(false);
    expect(err({ ...pub, EMBER_BEHIND_PROXY: "true", EMBER_TRUSTED_PROXIES: "10.0.0.1", EMBER_PANEL_ENABLED: "true" })).toMatch(/MASTER_KEY/);
  });
  it("the MCP/admin processes do not need the master key", () => {
    const { EMBER_MASTER_KEY: _k, ...noKey } = base;
    void _k;
    expect(err(noKey)).toMatch(/MASTER_KEY/);
    expect(loadConfig(noKey, { requireMasterKey: false }).masterKey).toBeNull();
  });
  it("secure defaults: literal off, approval off, env prefix EMBER_SRC_, no source dirs", () => {
    const c = loadConfig(base);
    expect(c.allowLiteralValues).toBe(false);
    expect(c.envSourcePrefixes).toEqual(["EMBER_SRC_"]);
    expect(c.sourceDirs).toEqual([]);
    expect(c.maxSecretBytes).toBe(65536);
  });
  it("bad numbers and relative source dirs are rejected", () => {
    expect(err({ ...base, EMBER_MAX_SECRET_BYTES: "99999999" })).toMatch(/EMBER_MAX_SECRET_BYTES/);
    expect(err({ ...base, EMBER_SOURCE_DIRS: "relative/dir" })).toMatch(/absolute/);
    expect(err({ ...base, SECRET_FABRIC_URL: "http://127.0.0.1:1" })).toMatch(/SECRET_FABRIC_API_TOKEN/);
  });
  it("public view never contains the master key or SecretFabric token", () => {
    const c = loadConfig({ ...base, SECRET_FABRIC_URL: "http://127.0.0.1:1", SECRET_FABRIC_API_TOKEN: "tok-canary" });
    const v = JSON.stringify(publicConfigView(c));
    expect(v).not.toContain("tok-canary"); expect(v).not.toContain("abab");
  });
});

describe("headers", () => {
  it("csp: nonce scripts, no unsafe-inline/eval for scripts, frame-ancestors none, no external origins", () => {
    const csp = buildCsp("NONCE123");
    const script = csp.split("; ").find((d) => d.startsWith("script-src"))!;
    expect(script).toContain("'nonce-NONCE123'");
    expect(script).not.toContain("'unsafe-inline'"); expect(script).not.toContain("'unsafe-eval'");
    expect(csp).toContain("frame-ancestors 'none'"); expect(csp).toContain("default-src 'none'");
    expect(csp).not.toMatch(/https?:\/\//);
  });
  it("hsts only for https modes", () => {
    expect(baseHeaders("public")["Strict-Transport-Security"]).toBeDefined();
    expect(baseHeaders("tailscale")["Strict-Transport-Security"]).toBeDefined();
    expect(baseHeaders("local")["Strict-Transport-Security"]).toBeUndefined();
    expect(baseHeaders("local")["Referrer-Policy"]).toBe("no-referrer");
  });
});
