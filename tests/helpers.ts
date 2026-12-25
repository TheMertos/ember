import fs from "node:fs";
import path from "node:path";
import { openDb, type Db } from "@/core/db";
import { loadConfig, type Config } from "@/core/config";

const ROOT = path.resolve(import.meta.dirname, "..");
let n = 0;
const made: string[] = [];
/** remove only the directories this process created (never the whole .scratch: gate logs and e2e state live there) */
export function cleanScratch() {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
}

export function applyMigrationsSql(): string[] {
  const dir = path.join(ROOT, "prisma/migrations");
  return fs
    .readdirSync(dir)
    .filter((d) => fs.statSync(path.join(dir, d)).isDirectory())
    .sort()
    .flatMap((d) => fs.readFileSync(path.join(dir, d, "migration.sql"), "utf8").split(/;\s*\n/).map((s) => s.trim()).filter(Boolean));
}

export async function makeDb(): Promise<{ db: Db; dir: string; file: string }> {
  const dir = path.join(ROOT, ".scratch", `t${process.pid}-${Date.now()}-${n++}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  made.push(dir);
  const file = path.join(dir, "ember.sqlite");
  const db = await openDb(file);
  for (const stmt of applyMigrationsSql()) await db.$executeRawUnsafe(stmt);
  return { db, dir, file };
}

export function testConfig(over: Record<string, string> = {}): Config {
  return loadConfig({
    EMBER_MODE: "local",
    EMBER_BASE_URL: "http://localhost:4000",
    EMBER_MASTER_KEY: "00".repeat(32),
    ...over,
  });
}
