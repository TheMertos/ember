// Secret sources. The model supplies REFERENCES; the secret is read here, in the server process,
// and goes straight into the envelope. Error messages are generic: never include content or tokens.
import fs from "node:fs";
import path from "node:path";
import { randomInt } from "node:crypto";
import { z } from "zod";
import type { Config } from "./config";
import type { Record_ } from "./envelope";

export class SourceError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

export const SourceSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("file"), path: z.string().min(1).max(4096), as: z.enum(["text", "file"]).optional() }).strict(),
  z.object({ type: z.literal("env"), name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/) }).strict(),
  z.object({ type: z.literal("secretfabric"), resource: z.string().min(1).max(120), field: z.string().regex(/^[A-Za-z0-9_.-]{1,120}$/) }).strict(),
  z.object({
    type: z.literal("generate"),
    kind: z.enum(["password", "token"]).optional(),
    length: z.number().int().min(12).max(128).optional(),
    charset: z.enum(["alnum", "alnum_symbols", "hex", "base64url", "digits"]).optional(),
  }).strict(),
  z.object({ type: z.literal("literal"), value: z.string().min(1).max(1_048_576) }).strict(),
]);
export type Source = z.infer<typeof SourceSchema>;

const CHARSETS: Record<string, string> = {
  alnum: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
  alnum_symbols: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!#$%&()*+,-./:;<=>?@[]^_{|}~",
  hex: "0123456789abcdef",
  base64url: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_",
  digits: "0123456789",
};

export function generateSecret(o: { kind?: "password" | "token"; length?: number; charset?: string }): string {
  const kind = o.kind ?? "password";
  const length = o.length ?? (kind === "password" ? 24 : 32);
  const charset = o.charset ?? "alnum";
  const alphabet = CHARSETS[charset];
  if (!alphabet) throw new SourceError("bad_charset");
  if (length > 128 || length < 8) throw new SourceError("bad_length");
  if (charset === "digits" && length < 8) throw new SourceError("weak_policy");
  if (kind === "password" && charset !== "digits" && length < 12) throw new SourceError("weak_policy");
  const needClasses = charset === "alnum_symbols" || charset === "alnum" ? [/[a-z]/, /[A-Z]/, /[0-9]/, ...(charset === "alnum_symbols" ? [/[^A-Za-z0-9]/] : [])] : [];
  for (;;) {
    // randomInt is CSPRNG-backed and uses rejection sampling (no modulo bias)
    let s = "";
    for (let i = 0; i < length; i++) s += alphabet[randomInt(alphabet.length)];
    if (kind === "password" && needClasses.some((re) => !re.test(s))) continue;
    return s;
  }
}

const te = new TextEncoder();
const ENV_DENY = new Set(["EMBER_MASTER_KEY", "SECRET_FABRIC_API_TOKEN", "DATABASE_URL", "EMBER_DB_PATH"]);

function toRecord(bytes: Uint8Array, as: "text" | "file" | undefined, name: string | undefined): Record_ {
  let utf8 = true;
  let text = "";
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.includes("\0")) utf8 = false;
  } catch {
    utf8 = false;
  }
  const kind = as ?? (utf8 ? "text" : "file");
  if (kind === "text") {
    if (!utf8) throw new SourceError("not_utf8");
    return { kind: "text", data: te.encode(text.replace(/\r?\n$/, "")) };
  }
  return { kind: "file", name: name ?? "secret.bin", mime: "application/octet-stream", data: bytes };
}

function within(dir: string, p: string) {
  return p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
}

export function readFileSource(cfg: Config, p: string): Buffer {
  if (!cfg.sourceDirs.length || !path.isAbsolute(p)) throw new SourceError("source_not_allowed");
  let real: string;
  try {
    real = fs.realpathSync(p);
  } catch {
    // distinguish "missing" only when the unresolved path is lexically inside an allowed dir
    const lex = path.resolve(p);
    if (cfg.sourceDirs.some((d) => within(path.resolve(d), lex))) throw new SourceError("source_not_found");
    throw new SourceError("source_not_allowed");
  }
  const lexDirs = cfg.sourceDirs.map((d) => path.resolve(d));
  const realDirs = lexDirs.map((d) => {
    try { return fs.realpathSync(d); } catch { return d; }
  });
  // realpath resolved every symlink: a link pointing out of the allowlist ends up outside it.
  if (!realDirs.some((d) => within(d, real))) throw new SourceError("source_not_allowed");
  // Strict: no symlink at all between the allowed root and the file (even one that stays inside).
  if (isSymlinkChain(p, [...lexDirs, ...realDirs])) throw new SourceError("source_not_allowed");
  let fd: number | null = null;
  try {
    fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new SourceError("source_not_allowed");
    if ((st.mode & 0o077) !== 0) throw new SourceError("source_mode_too_open");
    if (typeof process.getuid === "function" && st.uid !== process.getuid()) throw new SourceError("source_not_allowed");
    if (st.size > cfg.maxSecretBytes) throw new SourceError("source_too_large");
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const n = fs.readSync(fd, buf, off, st.size - off, off);
      if (n === 0) break;
      off += n;
    }
    return buf.subarray(0, off);
  } catch (e) {
    if (e instanceof SourceError) throw e;
    throw new SourceError("source_not_found");
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/** true when any component of p below an allowed root is a symlink. */
function isSymlinkChain(p: string, dirs?: string[]): boolean {
  const abs = path.resolve(p);
  const roots = dirs ?? [];
  let cur = abs;
  for (let i = 0; i < 64; i++) {
    if (roots.some((r) => cur === r)) return false;
    try {
      if (fs.lstatSync(cur).isSymbolicLink()) return true;
    } catch {
      return false;
    }
    const parent = path.dirname(cur);
    if (parent === cur) return false;
    cur = parent;
  }
  return true;
}

async function resolveSecretFabric(cfg: Config, resource: string, field: string): Promise<Uint8Array> {
  const sf = cfg.secretFabric;
  const ok = sf && sf.allowlist.some((a) => a === "*" || a === resource || (a.endsWith("*") && resource.startsWith(a.slice(0, -1))));
  if (!sf || !ok) throw new SourceError("source_not_allowed");
  try {
    const res = await fetch(`${sf.url}/api/resolve`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${sf.token}`, "x-hermes-principal": sf.principal },
      // purpose = resource name (sibling-service convention); the value is never logged
      body: JSON.stringify({ resourceName: resource, purpose: resource, fieldPaths: [field] }),
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });
    if (!res.ok) throw new SourceError("secretfabric_failed");
    const j = (await res.json()) as { fields?: Record<string, unknown> };
    const v = j.fields?.[field];
    if (typeof v !== "string" || !v) throw new SourceError("secretfabric_failed");
    return te.encode(v);
  } catch (e) {
    if (e instanceof SourceError) throw e;
    throw new SourceError("secretfabric_failed");
  }
}

export async function resolveSource(cfg: Config, src: Source): Promise<Record_> {
  let rec: Record_;
  switch (src.type) {
    case "file": {
      const buf = readFileSource(cfg, src.path);
      rec = toRecord(new Uint8Array(buf), src.as, path.basename(src.path));
      break;
    }
    case "env": {
      if (!cfg.envSourcePrefixes.some((p) => src.name.startsWith(p)) || ENV_DENY.has(src.name)) throw new SourceError("source_not_allowed");
      const v = process.env[src.name];
      if (v === undefined || v === "") throw new SourceError("source_not_found");
      rec = { kind: "text", data: te.encode(v) };
      break;
    }
    case "secretfabric":
      rec = { kind: "text", data: await resolveSecretFabric(cfg, src.resource, src.field) };
      break;
    case "generate":
      rec = { kind: "text", data: te.encode(generateSecret(src)) };
      break;
    case "literal":
      if (!cfg.allowLiteralValues) throw new SourceError("literal_disabled");
      rec = { kind: "text", data: te.encode(src.value) };
      break;
  }
  if (rec.data.length > cfg.maxSecretBytes) throw new SourceError("source_too_large");
  if (rec.data.length === 0) throw new SourceError("source_empty");
  return rec;
}
