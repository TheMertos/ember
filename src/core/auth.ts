// Single-operator authentication: Argon2id password + mandatory TOTP, hashed-at-rest sessions,
// persisted login throttling, one-time setup token. Node-only (not imported by the browser bundle).
import { argon2, createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import * as OTPAuth from "otpauth";
import type { Db } from "./db";
import type { Config } from "./config";

const argon2p = promisify(argon2);
const nowS = () => Math.floor(Date.now() / 1000);
const sha256hex = (s: string) => createHash("sha256").update(s).digest("hex");
const P = { m: 19456, t: 2, p: 1 }; // OWASP minimum for Argon2id

export const SESSION_IDLE = 30 * 60;
export const SESSION_ABS = 12 * 3600;
const LOCK_WINDOW = 15 * 60;
const LIMITS = { ip: 5, global: 20 };

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const h = (await argon2p("argon2id", { message: pw, nonce: salt, parallelism: P.p, tagLength: 32, memory: P.m, passes: P.t })) as Buffer;
  return `argon2id$m=${P.m},t=${P.t},p=${P.p}$${salt.toString("base64url")}$${h.toString("base64url")}`;
}

export async function verifyPassword(stored: string, pw: string): Promise<boolean> {
  const m = /^argon2id\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/.exec(stored);
  if (!m) return false;
  const [mem, t, p] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mem < 8192 || mem > 262144 || t < 1 || t > 10 || p < 1 || p > 4) return false; // refuse absurd stored params
  const salt = Buffer.from(m[4], "base64url");
  const want = Buffer.from(m[5], "base64url");
  const got = (await argon2p("argon2id", { message: pw, nonce: salt, parallelism: p, tagLength: want.length, memory: mem, passes: t })) as Buffer;
  return got.length === want.length && timingSafeEqual(got, want);
}

// ---- TOTP secret encrypted at rest with the master key ----
function mk(cfg: Config): Buffer {
  if (!cfg.masterKey) throw new Error("master_key_missing");
  return cfg.masterKey;
}
export function encryptSecret(cfg: Config, plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", mk(cfg), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return Buffer.concat([iv, ct, c.getAuthTag()]).toString("base64url");
}
export function decryptSecret(cfg: Config, enc: string): string {
  const b = Buffer.from(enc, "base64url");
  const d = createDecipheriv("aes-256-gcm", mk(cfg), b.subarray(0, 12));
  d.setAuthTag(b.subarray(b.length - 16));
  return Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]).toString("utf8");
}

const totp = (secretB32: string) => new OTPAuth.TOTP({ issuer: "EMBER", label: "operator", algorithm: "SHA1", digits: 6, period: 30, secret: OTPAuth.Secret.fromBase32(secretB32) });
/** returns the matched time step or null (window ±1 step) */
function totpStep(secretB32: string, token: string): number | null {
  if (!/^\d{6}$/.test(token)) return null;
  const d = totp(secretB32).validate({ token, window: 1 });
  if (d === null) return null;
  return Math.floor(Date.now() / 1000 / 30) + d;
}

// ---- setup ----
export async function operatorState(db: Db): Promise<"none" | "pending" | "active"> {
  const o = await db.operator.findUnique({ where: { id: 1 } });
  return !o ? "none" : o.activated ? "active" : "pending";
}

/** Creates (and returns, to be logged ONCE) a setup token when no active operator exists; null if one is already outstanding. */
export async function ensureSetupToken(db: Db, force = false): Promise<string | null> {
  if ((await operatorState(db)) === "active") return null;
  if (!force && (await db.setupToken.count()) > 0) return null;
  const tok = randomBytes(32).toString("base64url");
  await db.setupToken.deleteMany();
  await db.setupToken.create({ data: { id: 1, tokenHash: sha256hex(tok), createdAt: nowS() } });
  return tok;
}

async function checkSetupToken(db: Db, tok: string): Promise<void> {
  const row = await db.setupToken.findUnique({ where: { id: 1 } });
  const a = Buffer.from(sha256hex(tok)); const b = Buffer.from(row?.tokenHash ?? "0".repeat(64));
  if (!row || a.length !== b.length || !timingSafeEqual(a, b)) throw new Error("invalid_setup_token");
}

export async function beginSetup(db: Db, cfg: Config, token: string, password: string): Promise<{ secret: string; uri: string }> {
  if ((await operatorState(db)) === "active") throw new Error("already_configured");
  await checkSetupToken(db, token);
  if (password.length < 12 || password.length > 256) throw new Error("weak_password");
  const secret = new OTPAuth.Secret({ size: 20 }).base32;
  await db.operator.deleteMany();
  await db.operator.create({ data: { id: 1, passwordHash: await hashPassword(password), totpSecretEnc: encryptSecret(cfg, secret), activated: false, createdAt: nowS() } });
  return { secret, uri: totp(secret).toString() };
}

export async function finishSetup(db: Db, cfg: Config, token: string, code: string): Promise<void> {
  await checkSetupToken(db, token);
  const o = await db.operator.findUnique({ where: { id: 1 } });
  if (!o || o.activated) throw new Error("invalid_code");
  const step = totpStep(decryptSecret(cfg, o.totpSecretEnc), code);
  if (step === null) throw new Error("invalid_code");
  await db.operator.update({ where: { id: 1 }, data: { activated: true } });
  await db.setupToken.deleteMany();
}

export async function resetOperator(db: Db): Promise<string> {
  await db.session.deleteMany();
  await db.operator.deleteMany();
  await db.loginFailure.deleteMany();
  return (await ensureSetupToken(db, true))!;
}

// ---- throttling ----
async function lockedUntil(db: Db, key: string, now: number): Promise<boolean> {
  const f = await db.loginFailure.findUnique({ where: { key } });
  return !!f && f.until !== null && f.until > now;
}
async function recordFailure(db: Db, key: string, limit: number, now: number): Promise<void> {
  const f = await db.loginFailure.findUnique({ where: { key } });
  if (!f || f.first < now - LOCK_WINDOW) {
    await db.loginFailure.upsert({ where: { key }, create: { key, count: 1, first: now, until: null }, update: { count: 1, first: now, until: null } });
    return;
  }
  const count = f.count + 1;
  await db.loginFailure.update({ where: { key }, data: { count, until: count >= limit ? now + LOCK_WINDOW : f.until } });
}

const DUMMY = "argon2id$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

export async function login(db: Db, cfg: Config, ipKey: string, password: string, code: string): Promise<{ ok: true } | { ok: false; reason: "invalid" | "locked" }> {
  const now = nowS();
  if ((await lockedUntil(db, ipKey, now)) || (await lockedUntil(db, "global", now))) return { ok: false, reason: "locked" };
  const o = await db.operator.findUnique({ where: { id: 1 } });
  const active = !!o && o.activated;
  // constant work: always run the Argon2 verification and the TOTP check
  const pwOk = await verifyPassword(active ? o!.passwordHash : DUMMY, password);
  let step: number | null = null;
  if (active) step = totpStep(decryptSecret(cfg, o!.totpSecretEnc), code);
  const fresh = step !== null && step > o!.lastTotpStep;
  if (active && pwOk && fresh) {
    // replay guard: the step advances atomically; a concurrent reuse of the same code loses
    const n = await db.$executeRaw`UPDATE Operator SET lastTotpStep = ${step} WHERE id = 1 AND lastTotpStep < ${step}`;
    if (n === 1) {
      await db.loginFailure.deleteMany({ where: { key: ipKey } });
      return { ok: true };
    }
  }
  await recordFailure(db, ipKey, LIMITS.ip, now);
  await recordFailure(db, "global", LIMITS.global, now);
  return { ok: false, reason: "invalid" };
}

// ---- sessions ----
export async function createSession(db: Db): Promise<{ token: string; csrf: string }> {
  const token = randomBytes(32).toString("base64url");
  const csrf = randomBytes(32).toString("base64url");
  const now = nowS();
  await db.session.create({ data: { id: sha256hex(token), csrf, createdAt: now, lastSeenAt: now, expiresAt: now + SESSION_ABS } });
  return { token, csrf };
}

export async function getSession(db: Db, token: string): Promise<{ csrf: string } | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const id = sha256hex(token);
  const s = await db.session.findUnique({ where: { id } });
  const now = nowS();
  if (!s) return null;
  if (s.expiresAt <= now || s.lastSeenAt < now - SESSION_IDLE) {
    await db.session.deleteMany({ where: { id } });
    return null;
  }
  if (s.lastSeenAt < now - 60) await db.session.update({ where: { id }, data: { lastSeenAt: now } });
  return { csrf: s.csrf };
}

export async function destroySession(db: Db, token: string): Promise<void> {
  await db.session.deleteMany({ where: { id: sha256hex(token) } });
}
