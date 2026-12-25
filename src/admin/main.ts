// Host-side admin commands (shell access = trust). Output never contains passwords or TOTP secrets.
import { loadConfig } from "@/core/config";
import { openDb } from "@/core/db";
import { operatorState, resetOperator } from "@/core/auth";

async function main() {
  const cmd = process.argv[2];
  const cfg = loadConfig(process.env, { requireMasterKey: false }); // the MCP/admin processes never need the TOTP master key
  const db = await openDb(cfg.dbPath);
  if (cmd === "reset-operator") {
    const tok = await resetOperator(db);
    process.stdout.write(`operator removed, all sessions ended.\nopen: ${cfg.baseUrl}/panel/setup\none-time setup token: ${tok}\n`);
  } else if (cmd === "status") {
    process.stdout.write(`operator: ${await operatorState(db)}\n`);
  } else {
    process.stderr.write("usage: ember-admin reset-operator | status\n");
    process.exit(2);
  }
  await db.$disconnect();
}
main().catch((e) => {
  process.stderr.write(`ember-admin failed: ${e instanceof Error ? e.message : "error"}\n`);
  process.exit(1);
});
