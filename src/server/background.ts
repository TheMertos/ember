import "server-only";
import { getRuntime } from "./runtime";
import { compact, purgeRetention, sweepExpired } from "@/core/store";
import { ensureSetupToken, operatorState } from "@/core/auth";
import { log } from "@/core/log";

export async function startBackground(): Promise<void> {
  const { cfg, db } = await getRuntime(); // throws ConfigError => process fails at startup
  try {
    await db.link.count();
  } catch {
    log("error", "database not migrated; run `yarn db:migrate`", { code: "db_not_migrated" });
    process.exit(1);
  }
  log("info", "ember starting", { mode: cfg.mode });
  if (cfg.panelEnabled && (await operatorState(db)) !== "active") {
    const tok = await ensureSetupToken(db, true);
    // Deliberate, documented exception: the one-time setup token is the first-run credential and is
    // printed to the server log (like the sibling Ajaw design). It is only valid until the operator exists.
    process.stderr.write(`\nEMBER FIRST-RUN SETUP\n  open: ${cfg.baseUrl}/panel/setup\n  one-time setup token: ${tok}\n\n`);
  }
  await sweepExpired(db);
  setInterval(() => void sweepExpired(db).catch(() => log("error", "sweep failed", { code: "sweep" })), 60_000).unref();
  let day = 0;
  setInterval(() => {
    void (async () => {
      await purgeRetention(db, cfg.retentionDays);
      if (++day % 7 === 0) await compact(db);
    })().catch(() => log("error", "purge failed", { code: "purge" }));
  }, 24 * 3600_000).unref();
  await purgeRetention(db, cfg.retentionDays);
}
