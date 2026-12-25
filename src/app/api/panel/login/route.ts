import { createSession, login, SESSION_ABS } from "@/core/auth";
import { clientIp, hit, json, readJson, sameOrigin, sessionCookie, unavailable } from "@/server/http";
import { getRuntime } from "@/server/runtime";
import * as store from "@/core/store";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const { cfg, db } = await getRuntime();
  if (!cfg.panelEnabled) return unavailable();
  if (!sameOrigin(req, cfg)) return json({ error: "bad_origin" }, 403);
  const ip = clientIp(req, cfg);
  if (!hit(`login:${ip}`, 30, 60_000)) return json({ error: "rate_limited" }, 429);
  const b = (await readJson(req, 2048)) as { password?: unknown; code?: unknown } | undefined;
  if (!b || typeof b.password !== "string" || typeof b.code !== "string" || b.password.length > 256) return json({ error: "invalid" }, 400);
  const r = await login(db, cfg, `ip:${ip}`, b.password, b.code);
  if (!r.ok) {
    await store.audit(db, { actor: "panel", action: "login", outcome: r.reason });
    return json({ error: r.reason === "locked" ? "locked" : "invalid" }, r.reason === "locked" ? 429 : 401);
  }
  const s = await createSession(db);
  await store.audit(db, { actor: "panel", action: "login", outcome: "ok" });
  return json({ ok: true, csrf: s.csrf }, 200, { "set-cookie": sessionCookie(cfg, s.token, SESSION_ABS) });
}
