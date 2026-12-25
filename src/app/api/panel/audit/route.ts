import * as store from "@/core/store";
import { json, panelGuard } from "@/server/http";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const g = await panelGuard(req, false);
  if (!g.ok) return g.res;
  return json({ events: await store.listAudit(g.ctx.db, 200) });
}
