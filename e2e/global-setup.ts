import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { E2E_DIR, ROOT, type E2EEnv } from "./env";

async function waitFor(url: string, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (r.ok) return;
    } catch { /* not up yet */ }
    if (Date.now() > end) throw new Error("timeout waiting for " + url);
    await new Promise((r) => setTimeout(r, 300));
  }
}

export default async function globalSetup() {
  fs.rmSync(E2E_DIR, { recursive: true, force: true });
  fs.mkdirSync(E2E_DIR, { recursive: true, mode: 0o700 });
  const srcDir = path.join(E2E_DIR, "sources");
  fs.mkdirSync(srcDir, { recursive: true, mode: 0o700 });
  const rnd = () => randomBytes(9).toString("hex");
  const canary = { env: `CANARY-ENV-${rnd()}`, file: `CANARY-FILE-${rnd()}`, pass: `CANARY-PASS-${rnd()}`, ui: `CANARY-UI-${rnd()}`, uiPass: `CANARY-UIPASS-${rnd()}`, label: `label-${rnd()}` };
  fs.writeFileSync(path.join(srcDir, "pw.txt"), canary.file + "\n", { mode: 0o600 });
  fs.writeFileSync(path.join(srcDir, "key.bin"), Buffer.from([0, 1, 2, 3, 250, 251, 252, 253, 254, 255, ...Buffer.from("CANARY-BIN-" + rnd())]), { mode: 0o600 });
  fs.writeFileSync(path.join(srcDir, "loose.txt"), "x", { mode: 0o644 });
  fs.chmodSync(path.join(srcDir, "loose.txt"), 0o644);
  const outside = path.join(E2E_DIR, "outside.txt");
  fs.writeFileSync(outside, "nope", { mode: 0o600 });

  const dbFile = path.join(E2E_DIR, "ember.sqlite");
  const pubDb = path.join(E2E_DIR, "ember-public.sqlite");
  for (const f of [dbFile, pubDb]) execFileSync("yarn", ["-s", "prisma", "migrate", "deploy"], { cwd: ROOT, env: { ...process.env, DATABASE_URL: "file:" + f }, stdio: "pipe" });

  // throw-away self-signed loopback certificate (proves the HTTPS origin; not a tailnet certificate)
  const cert = path.join(E2E_DIR, "cert.pem"), key = path.join(E2E_DIR, "key.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"], { stdio: "pipe" });

  const baseUrl = "https://localhost:4443";
  const serverEnv: Record<string, string> = {
    EMBER_MODE: "tailscale", EMBER_BASE_URL: baseUrl, EMBER_DB_PATH: dbFile, EMBER_MASTER_KEY: randomBytes(32).toString("hex"),
    EMBER_SOURCE_DIRS: srcDir, EMBER_PASSPHRASE_DIR: path.join(E2E_DIR, "passphrases"),
    EMBER_SRC_CANARY: canary.env, EMBER_SRC_PASS: canary.pass,
    EMBER_MAX_ACTIVE_LINKS: "200", EMBER_REVEAL_RATE_PER_MIN: "300", EMBER_MAX_CREATES_PER_HOUR: "500",
  };
  const logFile = path.join(E2E_DIR, "server.log"), pubLogFile = path.join(E2E_DIR, "server-public.log");
  const spawnApp = (port: number, env: Record<string, string>, log: string) =>
    spawn("node", [".next/standalone/server.js"], {
      cwd: ROOT, detached: true,
      env: { ...process.env, ...env, PORT: String(port), HOSTNAME: "127.0.0.1", NEXT_TELEMETRY_DISABLED: "1", NODE_ENV: "production" },
      stdio: ["ignore", fs.openSync(log, "a"), fs.openSync(log, "a")],
    });
  const a = spawnApp(4101, serverEnv, logFile);
  const b = spawnApp(4102, { EMBER_MODE: "public", EMBER_BASE_URL: "https://ember.example.org", EMBER_BEHIND_PROXY: "true", EMBER_TRUSTED_PROXIES: "127.0.0.1", EMBER_DB_PATH: pubDb }, pubLogFile);
  const p = spawn("node", ["scripts/tls-proxy.mjs", "4443", "4101", cert, key], { cwd: ROOT, detached: true, stdio: "ignore" });
  await waitFor("http://127.0.0.1:4101/api/health");
  await waitFor("http://127.0.0.1:4102/api/health");
  await waitFor(baseUrl + "/api/health").catch(async () => { await new Promise((r) => setTimeout(r, 500)); });
  const env: E2EEnv = {
    baseUrl, appUrl: "http://127.0.0.1:4101", pubUrl: "http://127.0.0.1:4102", dbFile, logFile, pubLogFile, srcDir, passDir: serverEnv.EMBER_PASSPHRASE_DIR,
    canary, pids: [a.pid!, b.pid!, p.pid!], mcpLog: path.join(E2E_DIR, "mcp.log"), urlsFile: path.join(E2E_DIR, "urls.json"), serverEnv,
  };
  fs.writeFileSync(path.join(E2E_DIR, "env.json"), JSON.stringify(env));
  fs.writeFileSync(env.urlsFile, "[]");
  fs.writeFileSync(path.join(E2E_DIR, "outside-path.txt"), outside);
  return async () => {
    for (const pid of env.pids) { try { process.kill(-pid, "SIGTERM"); } catch { /* gone */ } }
  };
}
