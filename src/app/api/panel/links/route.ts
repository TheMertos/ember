import { z } from "zod";
import { b64uDecode } from "@/core/b64";
import { EmberError, ingestClientLink } from "@/core/service";
import * as store from "@/core/store";
import { json, panelGuard, readJson } from "@/server/http";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const g = await panelGuard(req, false);
  if (!g.ok) return g.res;
  await store.sweepExpired(g.ctx.db);
  return json({ links: await store.listLinks(g.ctx.db, { limit: 100 }), active: await store.countActive(g.ctx.db) });
}

const Body = z.object({
  id: z.string(), label: z.string(), kind: z.enum(["text", "file"]), mode: z.union([z.literal(1), z.literal(2)]),
  expiresAt: z.number().int(), maxAttempts: z.number().int(), verifier: z.string().nullable(), data: z.string(), sizeBucket: z.number().int(),
}).strict();

export async function POST(req: Request) {
  const g = await panelGuard(req, true);
  if (!g.ok) return g.res;
  const raw = await readJson(req, Math.ceil(g.ctx.cfg.maxSecretBytes * 1.4) + 8192);
  const p = Body.safeParse(raw);
  if (!p.success) return json({ error: "invalid_params" }, 400);
  try {
    let data: Uint8Array;
    try { data = b64uDecode(p.data.data); } catch { return json({ error: "invalid_params" }, 400); }
    await ingestClientLink(g.ctx.db, g.ctx.cfg, { ...p.data, ttlSeconds: 0, data });
    return json({ ok: true, id: p.data.id }, 201);
  } catch (e) {
    if (e instanceof EmberError) return json({ error: e.code }, e.code === "duplicate" ? 409 : e.code.startsWith("limit") ? 429 : 400);
    return json({ error: "internal_error" }, 500);
  }
}
