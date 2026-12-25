// Verifies that `prisma migrate deploy` produced the expected schema on a fresh database.
import { createRequire } from "node:module";
const D = createRequire(import.meta.url)("better-sqlite3");
const d = new D(process.argv[2], { readonly: true });
const tables = d.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '_prisma%'").all().map((r) => r.name).sort();
const want = ["Approval", "AuditEvent", "Link", "LoginFailure", "Operator", "SecretBlob", "Session", "SetupToken"];
if (JSON.stringify(tables) !== JSON.stringify(want)) {
  console.error("unexpected tables:", tables);
  process.exit(1);
}
const applied = d.prepare("select count(*) c from _prisma_migrations where finished_at is not null").get().c;
console.log(`fresh database: ${tables.length} tables, ${applied} migration(s) applied`);
