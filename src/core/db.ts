import { PrismaBetterSqlite3 } from "@prisma/adapter-better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@/generated/prisma/client";

export type Db = PrismaClient;

/** Opens the SQLite database with the pragmas EMBER relies on (secure_delete, WAL). */
export async function openDb(dbPath: string): Promise<Db> {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  const adapter = new PrismaBetterSqlite3({ url: "file:" + dbPath });
  const db = new PrismaClient({ adapter });
  await db.$queryRawUnsafe("PRAGMA journal_mode=WAL");
  await db.$queryRawUnsafe("PRAGMA secure_delete=ON");
  await db.$queryRawUnsafe("PRAGMA busy_timeout=5000");
  await db.$queryRawUnsafe("PRAGMA synchronous=FULL");
  try {
    fs.chmodSync(dbPath, 0o600);
  } catch {
    /* file may not exist yet on a pristine volume; created lazily with umask */
  }
  return db;
}
