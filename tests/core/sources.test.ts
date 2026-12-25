import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { testConfig } from "../helpers";
import { resolveSource, generateSecret, SourceError } from "@/core/sources";

const root = path.resolve(".scratch", "src-" + process.pid);
const allowed = path.join(root, "allowed");
const outside = path.join(root, "outside");
const T = (s: string) => new TextDecoder().decode(new TextEncoder().encode(s));
let sf: http.Server; let sfUrl = ""; let lastReq: { headers: http.IncomingHttpHeaders; body: string } | null = null;

beforeAll(async () => {
  fs.mkdirSync(allowed, { recursive: true }); fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(allowed, "ok.txt"), "canary-file\n", { mode: 0o600 });
  fs.writeFileSync(path.join(allowed, "ro.txt"), "canary-ro", { mode: 0o400 });
  fs.writeFileSync(path.join(allowed, "loose.txt"), "x", { mode: 0o640 });
  fs.chmodSync(path.join(allowed, "loose.txt"), 0o640);
  fs.writeFileSync(path.join(allowed, "bin.key"), Buffer.from([0, 1, 2, 255]), { mode: 0o600 });
  fs.writeFileSync(path.join(allowed, "big.txt"), "a".repeat(2000), { mode: 0o600 });
  fs.writeFileSync(path.join(outside, "secret.txt"), "nope", { mode: 0o600 });
  fs.symlinkSync(path.join(outside, "secret.txt"), path.join(allowed, "link.txt"));
  fs.symlinkSync(outside, path.join(allowed, "dirlink"));
  sf = http.createServer((req, res) => {
    let body = ""; req.on("data", (c) => (body += c)); req.on("end", () => {
      lastReq = { headers: req.headers, body };
      const j = JSON.parse(body);
      if (req.headers.authorization !== "Bearer tok-canary") { res.statusCode = 401; return res.end("{}"); }
      if (j.resourceName !== "deploy-key") { res.statusCode = 404; return res.end('{"error":"resource_not_found"}'); }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ requestId: "r", fields: { [j.fieldPaths[0]]: "canary-from-sf" } }));
    });
  });
  await new Promise<void>((r) => sf.listen(0, "127.0.0.1", r));
  sfUrl = `http://127.0.0.1:${(sf.address() as AddressInfo).port}`;
});
afterAll(() => { sf.close(); fs.rmSync(root, { recursive: true, force: true }); });

const cfg = (o: Record<string, string> = {}) => testConfig({ EMBER_SOURCE_DIRS: allowed, EMBER_SRC_X: "", ...o });
const code = async (p: Promise<unknown>) => { try { await p; return "no-error"; } catch (e) { return e instanceof SourceError ? e.code : "other:" + (e as Error).message; } };

describe("file source", () => {
  it("reads an allowed 0600/0400 file as text, trimming one trailing newline", async () => {
    const r = await resolveSource(cfg(), { type: "file", path: path.join(allowed, "ok.txt") });
    expect(r.kind).toBe("text"); expect(T(new TextDecoder().decode(r.data))).toBe("canary-file");
    expect((await resolveSource(cfg(), { type: "file", path: path.join(allowed, "ro.txt") })).kind).toBe("text");
  });
  it("binary content becomes a file record with the basename", async () => {
    const r = await resolveSource(cfg(), { type: "file", path: path.join(allowed, "bin.key") });
    expect(r.kind).toBe("file"); expect(r.name).toBe("bin.key"); expect(Array.from(r.data)).toEqual([0, 1, 2, 255]);
    const f = await resolveSource(cfg(), { type: "file", path: path.join(allowed, "ok.txt"), as: "file" });
    expect(f.kind).toBe("file");
  });
  it("refuses: outside dir, ../ traversal, symlink escape (file and dir), loose mode, missing, oversize, relative", async () => {
    expect(await code(resolveSource(cfg(), { type: "file", path: path.join(outside, "secret.txt") }))).toBe("source_not_allowed");
    expect(await code(resolveSource(cfg(), { type: "file", path: path.join(allowed, "..", "outside", "secret.txt") }))).toBe("source_not_allowed");
    expect(await code(resolveSource(cfg(), { type: "file", path: path.join(allowed, "link.txt") }))).toBe("source_not_allowed");
    expect(await code(resolveSource(cfg(), { type: "file", path: path.join(allowed, "dirlink", "secret.txt") }))).toBe("source_not_allowed");
    expect(await code(resolveSource(cfg(), { type: "file", path: path.join(allowed, "loose.txt") }))).toBe("source_mode_too_open");
    expect(await code(resolveSource(cfg(), { type: "file", path: path.join(allowed, "nope.txt") }))).toBe("source_not_found");
    expect(await code(resolveSource(cfg({ EMBER_MAX_SECRET_BYTES: "1000" }), { type: "file", path: path.join(allowed, "big.txt") }))).toBe("source_too_large");
    expect(await code(resolveSource(cfg(), { type: "file", path: "ok.txt" }))).toBe("source_not_allowed");
  });
  it("no allowlist configured means files are disabled", async () => {
    expect(await code(resolveSource(testConfig(), { type: "file", path: path.join(allowed, "ok.txt") }))).toBe("source_not_allowed");
  });
});

describe("env source", () => {
  it("only prefixed names", async () => {
    process.env.EMBER_SRC_DB = "canary-env"; process.env.OTHER_THING = "no";
    expect(new TextDecoder().decode((await resolveSource(cfg(), { type: "env", name: "EMBER_SRC_DB" })).data)).toBe("canary-env");
    expect(await code(resolveSource(cfg(), { type: "env", name: "OTHER_THING" }))).toBe("source_not_allowed");
    expect(await code(resolveSource(cfg(), { type: "env", name: "EMBER_MASTER_KEY" }))).toBe("source_not_allowed");
    expect(await code(resolveSource(cfg(), { type: "env", name: "EMBER_SRC_MISSING" }))).toBe("source_not_found");
  });
});

describe("literal", () => {
  it("is refused by default and works only when enabled", async () => {
    expect(await code(resolveSource(testConfig(), { type: "literal", value: "x" }))).toBe("literal_disabled");
    const r = await resolveSource(testConfig({ EMBER_ALLOW_LITERAL_VALUES: "true" }), { type: "literal", value: "canary-lit" });
    expect(new TextDecoder().decode(r.data)).toBe("canary-lit");
  });
});

describe("secretfabric source", () => {
  it("scoped resolve: purpose = resource name, bearer + principal, allowlist enforced", async () => {
    const c = cfg({ SECRET_FABRIC_URL: sfUrl, SECRET_FABRIC_API_TOKEN: "tok-canary", EMBER_SF_RESOURCE_ALLOWLIST: "deploy-key" });
    const r = await resolveSource(c, { type: "secretfabric", resource: "deploy-key", field: "api.key" });
    expect(new TextDecoder().decode(r.data)).toBe("canary-from-sf");
    const j = JSON.parse(lastReq!.body);
    expect(j).toEqual({ resourceName: "deploy-key", purpose: "deploy-key", fieldPaths: ["api.key"] });
    expect(lastReq!.headers["x-hermes-principal"]).toBe("ember");
    expect(await code(resolveSource(c, { type: "secretfabric", resource: "other", field: "api.key" }))).toBe("source_not_allowed");
    const bad = cfg({ SECRET_FABRIC_URL: sfUrl, SECRET_FABRIC_API_TOKEN: "wrong", EMBER_SF_RESOURCE_ALLOWLIST: "deploy-key" });
    expect(await code(resolveSource(bad, { type: "secretfabric", resource: "deploy-key", field: "api.key" }))).toBe("secretfabric_failed");
    expect(await code(resolveSource(cfg(), { type: "secretfabric", resource: "deploy-key", field: "api.key" }))).toBe("source_not_allowed");
    const empty = cfg({ SECRET_FABRIC_URL: sfUrl, SECRET_FABRIC_API_TOKEN: "tok-canary" });
    expect(await code(resolveSource(empty, { type: "secretfabric", resource: "deploy-key", field: "api.key" }))).toBe("source_not_allowed");
  });
  it("error messages never echo the secret or token", async () => {
    const bad = cfg({ SECRET_FABRIC_URL: sfUrl, SECRET_FABRIC_API_TOKEN: "wrong-canary-token", EMBER_SF_RESOURCE_ALLOWLIST: "deploy-key" });
    try { await resolveSource(bad, { type: "secretfabric", resource: "deploy-key", field: "api.key" }); } catch (e) { expect(String((e as Error).message)).not.toMatch(/canary/); }
  });
});

describe("generate", () => {
  it("honours length/charset and uses CSPRNG output (different each time)", () => {
    const a = generateSecret({ kind: "password", length: 40, charset: "alnum_symbols" });
    const b = generateSecret({ kind: "password", length: 40, charset: "alnum_symbols" });
    expect(a).toHaveLength(40); expect(a).not.toBe(b);
    expect(a).toMatch(/[a-z]/); expect(a).toMatch(/[A-Z]/); expect(a).toMatch(/[0-9]/); expect(a).toMatch(/[^A-Za-z0-9]/);
    expect(generateSecret({ kind: "token", charset: "hex" })).toMatch(/^[0-9a-f]{32}$/);
    expect(generateSecret({ kind: "token", length: 43, charset: "base64url" })).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateSecret({ kind: "password", length: 12, charset: "alnum" })).toMatch(/^[A-Za-z0-9]{12}$/);
    expect(generateSecret({ kind: "password", length: 8, charset: "digits" })).toMatch(/^\d{8}$/);
  });
  it("rejects weak policies", () => {
    expect(() => generateSecret({ kind: "password", length: 8, charset: "alnum" })).toThrow();
    expect(() => generateSecret({ kind: "password", length: 6, charset: "digits" })).toThrow();
    expect(() => generateSecret({ kind: "password", length: 500, charset: "alnum" })).toThrow();
  });
  it("is unbiased over a small alphabet (chi-square sanity)", () => {
    const counts: Record<string, number> = {};
    for (let i = 0; i < 200; i++) for (const ch of generateSecret({ kind: "password", length: 50, charset: "digits" })) counts[ch] = (counts[ch] ?? 0) + 1;
    for (const d of "0123456789") expect(counts[d]).toBeGreaterThan(800);
  });
});
