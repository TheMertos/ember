import { ID_RE } from "@/core/link";
import * as store from "@/core/store";
import { json, panelGuard } from "@/server/http";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const g = await panelGuard(req, true);
  if (!g.ok) return g.res;
  const { id } = await ctx.params;
  if (!ID_RE.test(id)) return json({ error: "not_found" }, 404);
  const done = await store.revoke(g.ctx.db, id, "panel");
  const l = await store.getLink(g.ctx.db, id);
  if (!l) return json({ error: "not_found" }, 404);
  return json({ ok: true, revoked_now: done, state: l.state });
}
