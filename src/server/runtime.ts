import "server-only";
import { loadConfig, type Config } from "@/core/config";
import { openDb, type Db } from "@/core/db";

type Runtime = { cfg: Config; db: Db };
const g = globalThis as unknown as { __ember?: Promise<Runtime> };

/** One config + one DB client per process. Config errors are fatal and loud (startup). */
export function getRuntime(): Promise<Runtime> {
  g.__ember ??= (async () => {
    const cfg = loadConfig();
    const db = await openDb(cfg.dbPath);
    return { cfg, db };
  })();
  return g.__ember;
}
