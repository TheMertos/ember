import path from "node:path";

/** Same rule as prisma.config.ts: relative paths resolve against the project root (EMBER_HOME or cwd). */
export function resolveDbPath(p: string, home = process.env.EMBER_HOME ?? process.cwd()): string {
  const rel = p.replace(/^file:/, "");
  return path.isAbsolute(rel) ? rel : path.resolve(home, rel);
}
