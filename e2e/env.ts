import fs from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(import.meta.dirname, "..");
export const E2E_DIR = path.join(ROOT, ".scratch", "e2e");
export type E2EEnv = {
  baseUrl: string; appUrl: string; pubUrl: string; dbFile: string; logFile: string; pubLogFile: string; srcDir: string; passDir: string;
  canary: { env: string; file: string; pass: string; ui: string; uiPass: string; label: string }; pids: number[]; mcpLog: string; urlsFile: string;
  serverEnv: Record<string, string>;
};
export const loadEnv = (): E2EEnv => JSON.parse(fs.readFileSync(path.join(E2E_DIR, "env.json"), "utf8"));
