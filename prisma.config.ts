import "dotenv/config";
import path from "node:path";
import { defineConfig } from "prisma/config";

// One resolution rule for CLI and runtime: relative sqlite paths resolve
// against the project root (the directory of this file). Production should
// use an absolute path. Keep in sync with src/core/dburl.ts.
const raw = process.env.DATABASE_URL ?? "file:./data/ember.sqlite";
const rel = raw.replace(/^file:/, "");
const url = "file:" + (path.isAbsolute(rel) ? rel : path.resolve(import.meta.dirname, rel));

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: { url },
});
