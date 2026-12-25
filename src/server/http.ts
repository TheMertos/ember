import "server-only";
import { isTrustedProxy, type Config } from "@/core/config";
import { NO_STORE } from "@/core/headers";
import { getRuntime } from "./runtime";
import { getSession } from "@/core/auth";
import { createHash, timingSafeEqual } from "node:crypto";
import type { Db } from "@/core/db";

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": NO_STORE, ...headers } });
}
export const unavailable = () => json({ error: "unavailable" }, 404);

/** Browsers always send Origin on cross-origin and same-origin POST. Compared to EMBER_BASE_URL only, never Host. */
export function sameOrigin(req: Request, cfg: Config): boolean {
  return req.headers.get("origin") === cfg.baseUrl;
}

/**
 * Client address for throttling. The app must only be reachable through its proxy (loopback bind),
 * so X-Forwarded-For is set by our own proxy; the right-most entry that is not a trusted proxy wins.
 */
export function clientIp(req: Request, cfg: Config): string {
  if (cfg.mode === "local" && !req.headers.get("x-forwarded-for")) return "local";
  const xff = (req.headers.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (let i = xff.length - 1; i >= 0; i--) {
    if (!isTrustedProxy(cfg, xff[i])) return xff[i].slice(0, 64);
  }
  return xff[0]?.slice(0, 64) ?? "direct";
}

export async function readJson(req: Request, maxBytes: number): Promise<unknown | undefined> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > maxBytes) return undefined;
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return undefined;
  const reader = req.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = []; let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) { await reader.cancel(); return undefined; }
    chunks.push(value);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return undefined; }
}

// ---- in-memory fixed-window limiter (per process; DB-backed limits cover cross-process needs) ----
const buckets = new Map<string, { n: number; reset: number }>();
export function hit(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.reset <= now) {
    if (buckets.size > 10_000) for (const [k, v] of buckets) if (v.reset <= now) buckets.delete(k);
    buckets.set(key, { n: 1, reset: now + windowMs });
    return true;
  }
  b.n++;
  return b.n <= max;
}

export function cookieName(cfg: Config) {
  return cfg.mode === "local" ? "ember_session" : "__Host-ember_session";
}
export function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}
export function sessionCookie(cfg: Config, token: string, maxAge: number): string {
  const secure = cfg.mode !== "local" ? "; Secure" : "";
  return `${cookieName(cfg)}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

export type PanelCtx = { cfg: Config; db: Db; csrf: string; token: string };
/** Single guard used by every panel route: enabled, session, Origin + CSRF for writes. */
export async function panelGuard(req: Request, write: boolean): Promise<{ ok: true; ctx: PanelCtx } | { ok: false; res: Response }> {
  const { cfg, db } = await getRuntime();
  if (!cfg.panelEnabled) return { ok: false, res: unavailable() };
  const token = readCookie(req, cookieName(cfg));
  const s = token ? await getSession(db, token) : null;
  if (!s || !token) return { ok: false, res: json({ error: "unauthenticated" }, 401) };
  if (write) {
    if (!sameOrigin(req, cfg)) return { ok: false, res: json({ error: "bad_origin" }, 403) };
    const sent = req.headers.get("x-ember-csrf") ?? "";
    const a = createHash("sha256").update(sent).digest(); const b = createHash("sha256").update(s.csrf).digest();
    if (!timingSafeEqual(a, b)) return { ok: false, res: json({ error: "bad_csrf" }, 403) };
  }
  return { ok: true, ctx: { cfg, db, csrf: s.csrf, token } };
}
