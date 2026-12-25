import QRCode from "qrcode";
import { beginSetup, finishSetup } from "@/core/auth";
import { clientIp, hit, json, readJson, sameOrigin, unavailable } from "@/server/http";
import { getRuntime } from "@/server/runtime";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const { cfg, db } = await getRuntime();
  if (!cfg.panelEnabled) return unavailable();
  if (!sameOrigin(req, cfg)) return json({ error: "bad_origin" }, 403);
  if (!hit(`setup:${clientIp(req, cfg)}`, 10, 15 * 60_000)) return json({ error: "rate_limited" }, 429);
  const b = (await readJson(req, 4096)) as { step?: number; token?: string; password?: string; code?: string } | undefined;
  if (!b || typeof b.token !== "string") return json({ error: "invalid" }, 400);
  try {
    if (b.step === 1 && typeof b.password === "string") {
      const r = await beginSetup(db, cfg, b.token, b.password);
      const svg = await QRCode.toString(r.uri, { type: "svg", margin: 1, width: 192 });
      return json({ secret: r.secret, uri: r.uri, qr: "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64") });
    }
    if (b.step === 2 && typeof b.code === "string") {
      await finishSetup(db, cfg, b.token, b.code);
      return json({ ok: true });
    }
  } catch (e) {
    const m = e instanceof Error ? e.message : "";
    if (m === "weak_password") return json({ error: "weak_password" }, 400);
    return json({ error: "invalid" }, 403);
  }
  return json({ error: "invalid" }, 400);
}
