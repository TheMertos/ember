import { destroySession } from "@/core/auth";
import { json, panelGuard, sessionCookie } from "@/server/http";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const g = await panelGuard(req, true);
  if (!g.ok) return g.res;
  await destroySession(g.ctx.db, g.ctx.token);
  return json({ ok: true }, 200, { "set-cookie": sessionCookie(g.ctx.cfg, "", 0) });
}
