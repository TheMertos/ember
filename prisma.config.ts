import path from "node:path";
import { defineConfig } from "prisma/config";

try {
  process.loadEnvFile(); // optional .env in the project root (Node built-in; no dotenv dependency)
} catch {
  /* no .env: environment comes from the shell / systemd / Docker */
}

// One resolution rule for CLI and runtime: relative sqlite paths resolve against the project
// root (the directory of this file). Production should use an absolute path. Keep in sync with src/core/dburl.ts.
const raw = process.env.DATABASE_URL ?? (process.env.EMBER_DB_PATH ? `file:${process.env.EMBER_DB_PATH}` : "file:./data/ember.sqlite");
const rel = raw.replace(/^file:/, "");
const url = "file:" + (path.isAbsolute(rel) ? rel : path.resolve(import.meta.dirname, rel));

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url },
});
