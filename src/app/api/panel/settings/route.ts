import { publicConfigView } from "@/core/config";
import { json, panelGuard } from "@/server/http";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const g = await panelGuard(req, false);
  if (!g.ok) return g.res;
  return json({ config: publicConfigView(g.ctx.cfg) });
}
