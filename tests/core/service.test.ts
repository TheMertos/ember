import { describe, it, expect, beforeEach, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { makeDb, testConfig, cleanScratch } from "../helpers";
import * as store from "@/core/store";
import { createLink as createLinkSvc, EmberError, type CreateResult } from "@/core/service";
import { parseFragment } from "@/core/link";
import { deriveKeys, open, verifierOf } from "@/core/envelope";
import { b64uDecode } from "@/core/b64";
import type { Db } from "@/core/db";
import type { Config } from "@/core/config";

let db: Db; let dir: string; let cfg: Config;
const root = path.resolve(".scratch", "svc-" + process.pid);
afterAll(() => { cleanScratch(); fs.rmSync(root, { recursive: true, force: true }); });
beforeEach(async () => {
  ({ db, dir } = await makeDb());
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "k.txt"), "canary-svc-secret\n", { mode: 0o600 });
  cfg = testConfig({ EMBER_SOURCE_DIRS: path.join(root, "src"), EMBER_PASSPHRASE_DIR: path.join(dir, "pp"), EMBER_BASE_URL: "https://ember.example.org", EMBER_MODE: "tailscale" });
});

async function reveal(r: Extract<CreateResult, { status: "created" }>, passphrase?: string) {
  const u = new URL(r.url);
  const id = u.pathname.split("/")[2];
  const frag = parseFragment(u.hash)!;
  const keys = await deriveKeys({ id, mode: frag.mode, key: frag.key, salt: frag.mode === 2 ? frag.salt : undefined, passphrase });
  const verifier = keys.proof ? await verifierOf(keys.proof) : null;
  const c = await store.consume(db, id, verifier);
  if (c.result !== "ok") return c;
  return open(keys, { id, mode: c.mode as 1 | 2, expiresAt: c.expiresAt }, c.data);
}

describe("createLink service", () => {
  it("file source: link uses EMBER_BASE_URL, output has no secret, recipient can decrypt once", async () => {
    const r = await createLinkSvc(db, cfg, { label: "deploy key", source: { type: "file", path: path.join(root, "src", "k.txt") } });
    expect(r.status).toBe("created");
    if (r.status !== "created") return;
    expect(r.url.startsWith("https://ember.example.org/s/")).toBe(true);
    expect(JSON.stringify(r)).not.toContain("canary-svc-secret");
    const rec = await reveal(r);
    expect(new TextDecoder().decode((rec as { data: Uint8Array }).data)).toBe("canary-svc-secret");
    expect((await reveal(r) as { result: string }).result).toBe("unavailable");
  });

  it("generate source: stored directly, agent never sees it; decrypts to a policy-conform password", async () => {
    const r = await createLinkSvc(db, cfg, { label: "pw", source: { type: "generate", kind: "password", length: 32 } });
    if (r.status !== "created") throw new Error("x");
    expect(Object.keys(r).sort()).toEqual(["expires_at", "id", "kind", "max_attempts", "passphrase_required", "status", "url"].sort());
    const rec = (await reveal(r)) as { data: Uint8Array };
    expect(new TextDecoder().decode(rec.data)).toMatch(/^[A-Za-z0-9]{32}$/);
  });

  it("generated passphrase: delivery=file writes a 0600 file and returns only the path; link alone cannot open", async () => {
    const r = await createLinkSvc(db, cfg, { label: "p", source: { type: "file", path: path.join(root, "src", "k.txt") }, passphrase: { type: "generate" } });
    if (r.status !== "created") throw new Error("x");
    expect(r.passphrase?.delivery).toBe("file");
    const file = (r.passphrase as { path: string }).path;
    expect((fs.statSync(file).mode & 0o777)).toBe(0o600);
    const pass = fs.readFileSync(file, "utf8").trim();
    expect(pass).toMatch(/^[A-Za-z0-9]{20}$/);
    expect(JSON.stringify(r)).not.toContain(pass);
    expect(r.passphrase_required).toBe(true);
    const wrong = await reveal(r, "wrong-wrong-wrong");
    expect((wrong as { result: string }).result).toBe("wrong");
    const ok = (await reveal(r, pass)) as { data: Uint8Array };
    expect(new TextDecoder().decode(ok.data)).toBe("canary-svc-secret");
  }, 60000);

  it("passphrase delivery=return gives the value once with a warning", async () => {
    const r = await createLinkSvc(db, cfg, { label: "p", source: { type: "generate" }, passphrase: { type: "generate", length: 16 }, passphrase_delivery: "return" });
    if (r.status !== "created") throw new Error("x");
    expect(r.passphrase).toMatchObject({ delivery: "return", value: expect.stringMatching(/^[A-Za-z0-9]{16}$/) });
    expect((r.passphrase as { warning: string }).warning).toMatch(/model context/i);
  }, 60000);

  it("literal values are refused unless enabled; no audit contains the value", async () => {
    await expect(createLinkSvc(db, cfg, { label: "x", source: { type: "literal", value: "canary-lit" } })).rejects.toMatchObject({ code: "literal_disabled" });
    const c2 = testConfig({ EMBER_ALLOW_LITERAL_VALUES: "true" });
    const r = await createLinkSvc(db, c2, { label: "x", source: { type: "literal", value: "canary-lit" } });
    expect(r.status).toBe("created");
    expect(JSON.stringify(await store.listAudit(db))).not.toContain("canary-lit");
  });

  it("ttl bounds, label policy, limits", async () => {
    const src = { type: "generate" as const };
    await expect(createLinkSvc(db, cfg, { label: "x", source: src, ttl_seconds: 10 })).rejects.toMatchObject({ code: "invalid_params" });
    await expect(createLinkSvc(db, cfg, { label: "x", source: src, ttl_seconds: cfg.maxTtl + 1 })).rejects.toMatchObject({ code: "invalid_params" });
    await expect(createLinkSvc(db, cfg, { label: "bad\nlabel", source: src })).rejects.toMatchObject({ code: "invalid_params" });
    const small = testConfig({ EMBER_MAX_ACTIVE_LINKS: "2" });
    await createLinkSvc(db, small, { label: "a", source: src }); await createLinkSvc(db, small, { label: "b", source: src });
    await expect(createLinkSvc(db, small, { label: "c", source: src })).rejects.toMatchObject({ code: "limit_active_links" });
    const rate = testConfig({ EMBER_MAX_CREATES_PER_HOUR: "2", EMBER_MAX_ACTIVE_LINKS: "50" });
    await expect(createLinkSvc(db, rate, { label: "c", source: src })).rejects.toMatchObject({ code: "rate_limited" });
  });

  it("require_approval: step 1 changes nothing; operator approval; single use; hash bound", async () => {
    const c = testConfig({ EMBER_REQUIRE_APPROVAL: "true" });
    const params = { label: "ap", source: { type: "generate" as const } };
    const p = await createLinkSvc(db, c, params);
    expect(p.status).toBe("approval_required");
    if (p.status !== "approval_required") return;
    expect(await db.link.count()).toBe(0);
    await expect(createLinkSvc(db, c, { ...params, approval_id: p.approval_id })).rejects.toMatchObject({ code: "approval_not_approved" });
    await store.decideApproval(db, p.approval_id, true);
    await expect(createLinkSvc(db, c, { ...params, label: "changed", approval_id: p.approval_id })).rejects.toMatchObject({ code: "approval_hash_mismatch" });
    const ok = await createLinkSvc(db, c, { ...params, approval_id: p.approval_id });
    expect(ok.status).toBe("created");
    await expect(createLinkSvc(db, c, { ...params, approval_id: p.approval_id })).rejects.toBeInstanceOf(EmberError);
  });

  it("client-side created links (panel) are ingested as opaque ciphertext", async () => {
    const { ingestClientLink } = await import("@/core/service");
    const id = "A".repeat(22);
    await ingestClientLink(db, cfg, { id, label: "ui", kind: "text", mode: 1, ttlSeconds: 600, maxAttempts: 5, verifier: null, expiresAt: Math.floor(Date.now() / 1000) + 600, data: new Uint8Array(300).fill(7), sizeBucket: 256 });
    expect((await store.getLink(db, id))?.createdBy).toBe("panel");
    await expect(ingestClientLink(db, cfg, { id, label: "ui", kind: "text", mode: 1, ttlSeconds: 600, maxAttempts: 5, verifier: null, expiresAt: Math.floor(Date.now() / 1000) + 600, data: new Uint8Array(300), sizeBucket: 256 })).rejects.toMatchObject({ code: "duplicate" });
    await expect(ingestClientLink(db, cfg, { id: "B".repeat(22), label: "ui", kind: "text", mode: 2, ttlSeconds: 600, maxAttempts: 5, verifier: null, expiresAt: Math.floor(Date.now() / 1000) + 600, data: new Uint8Array(300), sizeBucket: 256 })).rejects.toMatchObject({ code: "invalid_params" });
    void b64uDecode;
  });
});
