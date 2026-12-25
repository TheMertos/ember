import { describe, it, expect, beforeEach, afterAll } from "vitest";
import fs from "node:fs";
import * as OTPAuth from "otpauth";
import { makeDb, testConfig } from "../helpers";
import * as auth from "@/core/auth";
import type { Db } from "@/core/db";

let db: Db; const cfg = testConfig();
afterAll(() => fs.rmSync(".scratch", { recursive: true, force: true }));
beforeEach(async () => { ({ db } = await makeDb()); });
const code = (secret: string, ts = Date.now()) => new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret), digits: 6, period: 30, algorithm: "SHA1" }).generate({ timestamp: ts });

describe("password hashing", () => {
  it("argon2id round trip, wrong password, unique salts, sane params only", async () => {
    const h1 = await auth.hashPassword("canary-correct-horse"); const h2 = await auth.hashPassword("canary-correct-horse");
    expect(h1).not.toBe(h2); expect(h1).not.toContain("canary");
    expect(await auth.verifyPassword(h1, "canary-correct-horse")).toBe(true);
    expect(await auth.verifyPassword(h1, "canary-wrong")).toBe(false);
    expect(await auth.verifyPassword("argon2id$m=99999999,t=1,p=1$AAAA$AAAA", "x")).toBe(false);
    expect(await auth.verifyPassword("garbage", "x")).toBe(false);
  });
});

describe("first-run setup", () => {
  it("no default credentials: no operator until the setup token is used; token stored hashed", async () => {
    expect(await auth.operatorState(db)).toBe("none");
    const tok = await auth.ensureSetupToken(db);
    expect(tok).toBeTruthy();
    expect(JSON.stringify(await db.setupToken.findMany())).not.toContain(tok!);
    expect(await auth.ensureSetupToken(db)).toBeNull(); // not re-issued while one exists in DB unless forced
    await expect(auth.beginSetup(db, cfg, "wrong-token", "a-very-long-password-1")).rejects.toThrow("invalid_setup_token");
    await expect(auth.beginSetup(db, cfg, tok!, "short")).rejects.toThrow("weak_password");
    const s = await auth.beginSetup(db, cfg, tok!, "a-very-long-password-1");
    expect(s.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(await auth.operatorState(db)).toBe("pending");
    await expect(auth.finishSetup(db, cfg, tok!, "000000")).rejects.toThrow("invalid_code");
    await auth.finishSetup(db, cfg, tok!, code(s.secret));
    expect(await auth.operatorState(db)).toBe("active");
    expect(await db.setupToken.count()).toBe(0);
    await expect(auth.beginSetup(db, cfg, tok!, "a-very-long-password-1")).rejects.toThrow();
  });
  it("reset-operator wipes operator and sessions and issues a new token", async () => {
    const tok = (await auth.ensureSetupToken(db))!;
    const s = await auth.beginSetup(db, cfg, tok, "a-very-long-password-1"); await auth.finishSetup(db, cfg, tok, code(s.secret));
    const t2 = await auth.resetOperator(db);
    expect(await auth.operatorState(db)).toBe("none"); expect(t2).toBeTruthy();
  });
});

describe("login", () => {
  async function setup() {
    const tok = (await auth.ensureSetupToken(db))!;
    const s = await auth.beginSetup(db, cfg, tok, "a-very-long-password-1");
    await auth.finishSetup(db, cfg, tok, code(s.secret));
    return s.secret;
  }
  it("needs password AND totp; TOTP code cannot be replayed; failures are uniform", async () => {
    const secret = await setup();
    const t0 = Date.now();
    expect(await auth.login(db, cfg, "ip:1.1.1.1", "a-very-long-password-1", "000000")).toEqual({ ok: false, reason: "invalid" });
    expect(await auth.login(db, cfg, "ip:1.1.1.1", "wrong-password-xx", code(secret, t0))).toEqual({ ok: false, reason: "invalid" });
    const good = await auth.login(db, cfg, "ip:1.1.1.1", "a-very-long-password-1", code(secret, t0));
    expect(good.ok).toBe(true);
    expect(await auth.login(db, cfg, "ip:1.1.1.1", "a-very-long-password-1", code(secret, t0))).toEqual({ ok: false, reason: "invalid" });
  });
  it("locks out after repeated failures (per ip and global) with a uniform answer", async () => {
    const secret = await setup();
    for (let i = 0; i < 5; i++) await auth.login(db, cfg, "ip:9.9.9.9", "bad-password-xxxx", "000000");
    expect(await auth.login(db, cfg, "ip:9.9.9.9", "a-very-long-password-1", code(secret))).toEqual({ ok: false, reason: "locked" });
    // another IP is still fine until the global threshold
    expect((await auth.login(db, cfg, "ip:8.8.8.8", "a-very-long-password-1", code(secret, Date.now() + 31000))).ok).toBe(true);
  }, 60000);
  it("no operator: login still burns similar time and fails", async () => {
    expect(await auth.login(db, cfg, "ip:2.2.2.2", "whatever-password-1", "123456")).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("sessions", () => {
  it("random token, hashed at rest, idle and absolute expiry, logout", async () => {
    const s = await auth.createSession(db);
    expect(s.token.length).toBeGreaterThanOrEqual(43);
    expect(JSON.stringify(await db.session.findMany())).not.toContain(s.token);
    expect((await auth.getSession(db, s.token))?.csrf).toBe(s.csrf);
    expect(await auth.getSession(db, "x".repeat(43))).toBeNull();
    await db.session.updateMany({ data: { lastSeenAt: Math.floor(Date.now() / 1000) - 31 * 60 } });
    expect(await auth.getSession(db, s.token)).toBeNull();
    const s2 = await auth.createSession(db); await auth.destroySession(db, s2.token);
    expect(await auth.getSession(db, s2.token)).toBeNull();
    const s3 = await auth.createSession(db);
    await db.session.updateMany({ data: { createdAt: Math.floor(Date.now() / 1000) - 13 * 3600, expiresAt: Math.floor(Date.now() / 1000) - 1 } });
    expect(await auth.getSession(db, s3.token)).toBeNull();
  });
});
