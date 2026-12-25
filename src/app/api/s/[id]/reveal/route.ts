import { createHash } from "node:crypto";
import { b64uDecode, b64uEncode } from "@/core/b64";
import { ID_RE } from "@/core/link";
import * as store from "@/core/store";
import { clientIp, hit, json, readJson, sameOrigin, unavailable } from "@/server/http";
import { getRuntime } from "@/server/runtime";
import { log } from "@/core/log";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The ONLY endpoint that consumes a link. Explicit POST after the human clicked Reveal.
 * Unknown / expired / used / revoked / burned all answer the same 404 body.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { cfg, db } = await getRuntime();
  if (!sameOrigin(req, cfg)) return json({ error: "bad_origin" }, 403);
  const ip = clientIp(req, cfg);
  if (!hit(`reveal:${ip}`, cfg.revealRatePerMin, 60_000) || !hit("reveal:global", 600, 60_000)) {
    log("warn", "reveal rate limited", { ip, route: "reveal" });
    return json({ error: "rate_limited" }, 429, { "retry-after": "60" });
  }
  const { id } = await ctx.params;
  const body = (await readJson(req, 512)) as { proof?: unknown } | undefined;
  if (body === undefined || typeof body !== "object" || body === null) return unavailable();
  let verifier: string | null = null;
  if (body.proof !== undefined && body.proof !== null) {
    if (typeof body.proof !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(body.proof)) return unavailable();
    verifier = createHash("sha256").update(b64uDecode(body.proof)).digest("hex");
  }
  if (!ID_RE.test(id)) return unavailable();
  const r = await store.consume(db, id, verifier);
  if (r.result === "unavailable") return unavailable();
  const meta = await store.getLink(db, id);
  if (r.result === "wrong") {
    await store.audit(db, { actor: "recipient", action: "reveal", linkId: id, label: meta?.label, kind: meta?.kind, outcome: "wrong_passphrase" });
    return json({ error: "wrong_passphrase", remaining: r.remaining }, 403);
  }
  await store.audit(db, { actor: "recipient", action: "reveal", linkId: id, label: meta?.label, kind: meta?.kind, outcome: "ok" });
  return json({ data: b64uEncode(r.data), expiresAt: r.expiresAt, mode: r.mode });
}
