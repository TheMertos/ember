import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Db } from "@/core/db";
import { publicConfigView, type Config } from "@/core/config";
import { CreateParams, EmberError, createLink } from "@/core/service";
import * as store from "@/core/store";
import { ID_RE } from "@/core/link";
import { log } from "@/core/log";

export const VERSION = "0.1.0";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
const ok = (v: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(v) }] });
const fail = (code: string, message?: string): ToolResult => ({ content: [{ type: "text", text: JSON.stringify({ error: code, ...(message ? { message } : {}) }) }], isError: true });
const iso = (s: number | null) => (s ? new Date(s * 1000).toISOString() : null);

function present(l: store.LinkRow) {
  return { id: l.id, label: l.label, kind: l.kind, state: l.state, passphrase_required: l.mode === 2, created_at: iso(l.createdAt), expires_at: iso(l.expiresAt), viewed_at: iso(l.viewedAt), attempts: l.attempts, max_attempts: l.maxAttempts, created_by: l.createdBy };
}

async function guard(tool: string, fn: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof EmberError) return fail(e.code, e.code === "invalid_params" ? e.message : undefined);
    log("error", "tool failed", { tool, code: "internal_error" });
    return fail("internal_error");
  }
}

export function buildServer(db: Db, cfg: Config): McpServer {
  const server = new McpServer({ name: "ember", version: VERSION });

  server.registerTool(
    "secret_link_create",
    {
      title: "Create a one-time secret link",
      description:
        "Hand a secret to a HUMAN through a one-time link so it never appears in chat. You pass a REFERENCE to the secret in `source` " +
        "(file path in an operator-allowlisted directory, env var name with the allowed prefix, a SecretFabric resource+field, or `generate` to create a random password/token that you will never see). " +
        "`literal` values only work if the operator enabled them and send the secret through your context: avoid. " +
        "Optional `passphrase` (generate or by reference) adds a second factor: deliver it to the human over a DIFFERENT channel than the link; default delivery writes it to a 0600 file and returns only the path. " +
        "The result contains the link (open once, then destroyed) but never the secret. Do not open the link yourself.",
      inputSchema: CreateParams.shape,
    },
    (args) => guard("secret_link_create", async () => ok(await createLink(db, cfg, args))),
  );

  server.registerTool(
    "secret_link_status",
    { title: "Status of a secret link", description: "State of one link (pending/viewed/expired/revoked/burned). Never returns secret material.", inputSchema: { id: z.string().regex(ID_RE) } },
    ({ id }) => guard("secret_link_status", async () => {
      const l = await store.getLink(db, id);
      return l ? ok(present(l)) : fail("not_found");
    }),
  );

  server.registerTool(
    "secret_link_list",
    {
      title: "List secret links",
      description: "Newest first, at most 100. Metadata only.",
      inputSchema: { state: z.enum(["pending", "viewed", "expired", "revoked", "burned"]).optional(), limit: z.number().int().min(1).max(100).optional() },
    },
    ({ state, limit }) => guard("secret_link_list", async () => ok({ links: (await store.listLinks(db, { state, limit })).map(present) })),
  );

  server.registerTool(
    "secret_link_revoke",
    { title: "Revoke a secret link", description: "Destroys the ciphertext of a pending link. Idempotent.", inputSchema: { id: z.string().regex(ID_RE) } },
    ({ id }) => guard("secret_link_revoke", async () => {
      const done = await store.revoke(db, id, "mcp");
      const l = await store.getLink(db, id);
      if (!l) return fail("not_found");
      return ok({ id, revoked_now: done, state: l.state });
    }),
  );

  server.registerTool(
    "health",
    { title: "EMBER health", description: "Database and configuration summary without secrets.", inputSchema: {} },
    () => guard("health", async () => {
      await db.$queryRaw`SELECT 1`;
      const all = await store.listLinks(db, { limit: 100 });
      const counts: Record<string, number> = {};
      for (const l of all) counts[l.state] = (counts[l.state] ?? 0) + 1;
      return ok({ status: "ok", version: VERSION, database: "ok", active_links: await store.countActive(db), recent_by_state: counts, config: publicConfigView(cfg) });
    }),
  );

  return server;
}
