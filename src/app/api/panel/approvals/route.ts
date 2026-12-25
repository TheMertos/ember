import * as store from "@/core/store";
import { json, panelGuard, readJson } from "@/server/http";
import { z } from "zod";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const g = await panelGuard(req, false);
  if (!g.ok) return g.res;
  const a = await store.listApprovals(g.ctx.db);
  return json({ approvals: a.map((x) => ({ id: x.id, summary: x.summary, createdAt: x.createdAt, expiresAt: x.expiresAt })) });
}

export async function POST(req: Request) {
  const g = await panelGuard(req, true);
  if (!g.ok) return g.res;
  const p = z.object({ id: z.string().min(10).max(64), approve: z.boolean() }).strict().safeParse(await readJson(req, 1024));
  if (!p.success) return json({ error: "invalid_params" }, 400);
  const done = await store.decideApproval(g.ctx.db, p.data.id, p.data.approve);
  await store.audit(g.ctx.db, { actor: "panel", action: p.data.approve ? "approve" : "deny", outcome: done ? "ok" : "not_pending" });
  return done ? json({ ok: true }) : json({ error: "not_found" }, 404);
}
