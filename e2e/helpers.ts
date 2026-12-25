import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import Database from "better-sqlite3";
import { ROOT, loadEnv, type E2EEnv } from "./env";

let cached: E2EEnv | null = null;
export const env = new Proxy({} as E2EEnv, { get: (_t, k) => (cached ??= loadEnv())[k as keyof E2EEnv] });

export class Mcp {
  private p: ChildProcessWithoutNullStreams;
  private pending = new Map<number, (v: any) => void>();
  private id = 1;
  constructor(extra: Record<string, string> = {}) {
    const { EMBER_MASTER_KEY: _omit, ...mcpEnv } = env.serverEnv; // the MCP process never gets the master key
    void _omit;
    this.p = spawn("node", ["bin/ember-mcp"], { cwd: ROOT, env: { ...process.env, ...mcpEnv, ...extra } });
    readline.createInterface({ input: this.p.stdout }).on("line", (l) => {
      let m: any;
      try { m = JSON.parse(l); } catch { throw new Error("non-JSON on MCP stdout: " + l.slice(0, 80)); }
      this.pending.get(m.id)?.(m);
    });
    this.p.stderr.on("data", (d) => fs.appendFileSync(env.mcpLog, d));
  }
  request(method: string, params?: unknown): Promise<any> {
    const id = this.id++;
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error("mcp timeout " + method)), 30000);
      this.pending.set(id, (v) => { clearTimeout(t); res(v); });
      this.p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  async init() {
    const r = await this.request("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "e2e", version: "1" } });
    this.p.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    return r;
  }
  async tool(name: string, args: unknown = {}): Promise<{ isError: boolean; json: any; raw: string }> {
    const r = await this.request("tools/call", { name, arguments: args });
    const raw = r.result?.content?.[0]?.text ?? JSON.stringify(r.error ?? r);
    let json: any; try { json = JSON.parse(raw); } catch { json = { raw }; }
    return { isError: !!r.result?.isError || !!r.error, json, raw };
  }
  close() { this.p.kill(); }
}

export function recordUrl(url: string) {
  const a = JSON.parse(fs.readFileSync(env.urlsFile, "utf8"));
  a.push(url);
  fs.writeFileSync(env.urlsFile, JSON.stringify(a));
}

export const idOf = (url: string) => new URL(url).pathname.split("/")[2];

export function db() {
  return new Database(env.dbFile);
}

export function logTail(file: string) {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
}

export function readSetupToken(): string {
  const m = /one-time setup token: (\S+)/.exec(logTail(env.logFile));
  if (!m) throw new Error("setup token not found in server log");
  return m[1];
}

export const SHOTS = path.join(ROOT, "e2e-artifacts");
