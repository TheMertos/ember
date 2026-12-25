import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "@/core/config";
import { openDb } from "@/core/db";
import { sweepExpired } from "@/core/store";
import { log } from "@/core/log";
import { buildServer } from "./server";

async function main() {
  const cfg = loadConfig(process.env, { requireMasterKey: false }); // the MCP/admin processes never need the TOTP master key
  const db = await openDb(cfg.dbPath);
  try {
    await db.link.count();
  } catch {
    log("error", "database not migrated; run `yarn db:migrate`", { code: "db_not_migrated" });
    process.exit(2);
  }
  await sweepExpired(db);
  const t = setInterval(() => void sweepExpired(db).catch(() => undefined), 60_000);
  t.unref();
  await buildServer(db, cfg).connect(new StdioServerTransport());
  log("info", "ember-mcp ready", { mode: cfg.mode });
  process.stdin.on("end", () => process.exit(0));
}

main().catch((e) => {
  log("error", "ember-mcp failed to start", { reason: e instanceof Error ? e.name : "error", code: e && typeof e === "object" && "code" in e ? String((e as { code: unknown }).code) : undefined });
  if (e instanceof Error && e.name === "ConfigError") process.stderr.write(`config error: ${e.message}\n`);
  process.exit(1);
});
