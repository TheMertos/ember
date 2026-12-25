// Link creation shared by MCP (server-side encryption of a referenced source) and the panel
// (client-side encryption; the server only ingests ciphertext).
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { Db } from "./db";
import type { Config } from "./config";
import { SourceSchema, resolveSource, generateSecret, SourceError } from "./sources";
import { buildFragment, buildUrl, newId, newKey, newSalt, ID_RE } from "./link";
import { deriveKeys, seal, verifierOf } from "./envelope";
import * as store from "./store";
import { log } from "./log";

export class EmberError extends Error {
  constructor(public code: string, message?: string) {
    super(message ?? code);
  }
}

const Label = z.string().min(1).max(80).regex(/^[^\p{Cc}\p{Cf}]+$/u, "no control characters");
const PassphraseSchema = z.union([
  z.object({ type: z.literal("generate"), length: z.number().int().min(12).max(64).optional() }).strict(),
  SourceSchema,
]);

export const CreateParams = z
  .object({
    label: Label,
    source: SourceSchema,
    ttl_seconds: z.number().int().min(60).optional(),
    passphrase: PassphraseSchema.optional(),
    passphrase_delivery: z.enum(["file", "return"]).optional(),
    max_attempts: z.number().int().min(1).max(10).optional(),
    approval_id: z.string().min(10).max(64).optional(),
  })
  .strict();
export type CreateInput = z.input<typeof CreateParams>;

export type CreateResult =
  | {
      status: "created"; id: string; url: string; expires_at: string; kind: "text" | "file";
      passphrase_required: boolean; max_attempts: number;
      passphrase?: { delivery: "file"; path: string } | { delivery: "return"; value: string; warning: string };
    }
  | { status: "approval_required"; approval_id: string; payload_hash: string; summary: string; expires_in_seconds: number; how: string };

const nowS = () => Math.floor(Date.now() / 1000);
const canonical = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(canonical).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}` : JSON.stringify(v);

/** Hash of the REFERENCES (never the resolved secret) so approval binds exactly what was previewed. */
export function payloadHash(p: z.infer<typeof CreateParams>): string {
  const { approval_id: _a, ...rest } = p;
  void _a;
  return createHash("sha256").update(canonical(rest)).digest("hex");
}

function summarize(p: z.infer<typeof CreateParams>): string {
  const src = p.source.type === "file" ? `file ${path.basename(p.source.path)}` : p.source.type === "env" ? `env ${p.source.name}` : p.source.type === "secretfabric" ? `secretfabric ${p.source.resource}/${p.source.field}` : p.source.type;
  return `${p.label} | source: ${src} | ttl: ${p.ttl_seconds ?? "default"}s | passphrase: ${p.passphrase ? p.passphrase.type : "none"}`;
}

export async function createLink(db: Db, cfg: Config, input: CreateInput): Promise<CreateResult> {
  const parsed = CreateParams.safeParse(input);
  if (!parsed.success) throw new EmberError("invalid_params", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const p = parsed.data;
  const ttl = p.ttl_seconds ?? cfg.defaultTtl;
  if (ttl > cfg.maxTtl) throw new EmberError("invalid_params", `ttl_seconds must be <= ${cfg.maxTtl}`);
  const maxAttempts = p.max_attempts ?? cfg.maxAttempts;
  const now = nowS();

  await store.sweepExpired(db);
  if ((await store.countActive(db)) >= cfg.maxActiveLinks) {
    await store.audit(db, { actor: "mcp", action: "create", label: p.label, outcome: "limit_active_links" });
    throw new EmberError("limit_active_links");
  }
  if ((await store.countCreatesSince(db, now - 3600)) >= cfg.maxCreatesPerHour) {
    await store.audit(db, { actor: "mcp", action: "create", label: p.label, outcome: "rate_limited" });
    throw new EmberError("rate_limited");
  }

  const hash = payloadHash(p);
  if (cfg.requireApproval) {
    if (!p.approval_id) {
      const id = await store.createApproval(db, hash, summarize(p), 600);
      await store.audit(db, { actor: "mcp", action: "approval_request", label: p.label, outcome: "pending" });
      return {
        status: "approval_required", approval_id: id, payload_hash: hash, summary: summarize(p), expires_in_seconds: 600,
        how: "A human must approve this request in the EMBER operator panel (Approvals), then call secret_link_create again with the identical parameters plus approval_id.",
      };
    }
    const u = await store.useApproval(db, p.approval_id, hash);
    if (u !== "ok") {
      await store.audit(db, { actor: "mcp", action: "create", label: p.label, outcome: `approval_${u}` });
      throw new EmberError(u === "not_approved" ? "approval_not_approved" : u === "hash_mismatch" ? "approval_hash_mismatch" : u === "expired" ? "approval_expired" : "approval_invalid");
    }
  }

  let record;
  try {
    record = await resolveSource(cfg, p.source);
  } catch (e) {
    const code = e instanceof SourceError ? e.code : "source_failed";
    await store.audit(db, { actor: "mcp", action: "create", label: p.label, outcome: code });
    throw new EmberError(code);
  }

  const id = newId();
  const key = newKey();
  const expiresAt = now + ttl;
  const mode = p.passphrase ? 2 : 1;
  let salt: string | undefined;
  let passValue: string | undefined;
  let generatedPass = false;
  if (p.passphrase) {
    salt = newSalt();
    if (p.passphrase.type === "generate") {
      generatedPass = true;
      passValue = generateSecret({ kind: "token", length: p.passphrase.length ?? 20, charset: "alnum" });
    } else {
      try {
        const r = await resolveSource(cfg, p.passphrase);
        passValue = new TextDecoder().decode(r.data);
      } catch (e) {
        const code = e instanceof SourceError ? e.code : "source_failed";
        await store.audit(db, { actor: "mcp", action: "create", label: p.label, outcome: "passphrase_" + code });
        throw new EmberError("passphrase_" + code);
      }
    }
    if (passValue.length < 8) throw new EmberError("invalid_params", "passphrase must be at least 8 characters");
  }
  const keys = await deriveKeys({ id, mode, key, salt, passphrase: passValue });
  const data = await seal(keys, { id, mode, expiresAt }, record);
  const verifier = keys.proof ? await verifierOf(keys.proof) : null;

  let passOut: Extract<CreateResult, { status: "created" }>["passphrase"];
  let passFile: string | null = null;
  if (generatedPass && passValue) {
    if ((p.passphrase_delivery ?? "file") === "file") {
      fs.mkdirSync(cfg.passphraseDir, { recursive: true, mode: 0o700 });
      passFile = path.join(cfg.passphraseDir, `${id}.pass`);
      const fd = fs.openSync(passFile, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
      try { fs.writeSync(fd, passValue + "\n"); } finally { fs.closeSync(fd); }
      passOut = { delivery: "file", path: passFile };
    } else {
      passOut = {
        delivery: "return", value: passValue,
        warning: "This passphrase is now in the model context and chat history. Send it to the recipient through a DIFFERENT channel than the link, and do not repeat it.",
      };
    }
  }
  try {
    await store.createLink(db, { id, label: p.label, kind: record.kind, mode, createdBy: "mcp", expiresAt, maxAttempts, verifier, sizeBucket: data.length, data }, now);
  } catch (e) {
    if (passFile) fs.rmSync(passFile, { force: true });
    throw e;
  }
  await store.audit(db, { actor: "mcp", action: "create", linkId: id, label: p.label, kind: record.kind, outcome: "ok" });
  log("info", "link created", { id, kind: record.kind, mode });
  return {
    status: "created", id, url: buildUrl(cfg.baseUrl, id, buildFragment(mode, key, salt)),
    expires_at: new Date(expiresAt * 1000).toISOString(), kind: record.kind, passphrase_required: mode === 2, max_attempts: maxAttempts,
    ...(passOut ? { passphrase: passOut } : {}),
  };
}

export type ClientLink = {
  id: string; label: string; kind: "text" | "file"; mode: 1 | 2; ttlSeconds: number; expiresAt: number;
  maxAttempts: number; verifier: string | null; data: Uint8Array; sizeBucket: number;
};

/** Panel path: the browser encrypted already; validate shape and store opaque bytes. */
export async function ingestClientLink(db: Db, cfg: Config, l: ClientLink): Promise<void> {
  const now = nowS();
  const bad = (m: string) => new EmberError("invalid_params", m);
  if (!ID_RE.test(l.id)) throw bad("id");
  if (!z.string().min(1).max(80).regex(/^[^\p{Cc}\p{Cf}]+$/u).safeParse(l.label).success) throw bad("label");
  if (l.kind !== "text" && l.kind !== "file") throw bad("kind");
  if (l.mode !== 1 && l.mode !== 2) throw bad("mode");
  if ((l.mode === 2) !== (l.verifier !== null) || (l.verifier !== null && !/^[0-9a-f]{64}$/.test(l.verifier))) throw bad("verifier");
  if (l.maxAttempts < 1 || l.maxAttempts > 10) throw bad("max_attempts");
  if (!(l.expiresAt > now + 30 && l.expiresAt <= now + cfg.maxTtl + 60)) throw bad("expires_at");
  const overhead = 12 + 16 + 4096;
  if (l.data.length < 12 + 16 + 256 || l.data.length > cfg.maxSecretBytes + overhead + 1024) throw bad("size");
  if ((await store.countActive(db)) >= cfg.maxActiveLinks) throw new EmberError("limit_active_links");
  try {
    await store.createLink(db, { id: l.id, label: l.label, kind: l.kind, mode: l.mode, createdBy: "panel", expiresAt: l.expiresAt, maxAttempts: l.maxAttempts, verifier: l.verifier, sizeBucket: l.sizeBucket, data: l.data }, now);
  } catch {
    throw new EmberError("duplicate");
  }
  await store.audit(db, { actor: "panel", action: "create", linkId: l.id, label: l.label, kind: l.kind, outcome: "ok" });
}
