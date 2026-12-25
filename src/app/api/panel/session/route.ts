import { operatorState, getSession } from "@/core/auth";
import { cookieName, json, readCookie, unavailable } from "@/server/http";
import { getRuntime } from "@/server/runtime";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { cfg, db } = await getRuntime();
  if (!cfg.panelEnabled) return unavailable();
  const tok = readCookie(req, cookieName(cfg));
  const s = tok ? await getSession(db, tok) : null;
  return json({ state: await operatorState(db), authenticated: !!s, csrf: s?.csrf ?? null });
}
