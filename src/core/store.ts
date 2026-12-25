// Store: every state transition is a single SQL statement (SQLite serialises writers),
// so the web process and the MCP process can share one database safely.
import { randomBytes } from "node:crypto";
import type { Db } from "./db";

export type LinkState = "pending" | "viewed" | "revoked" | "burned" | "expired";
export type NewLink = {
  id: string; label: string; kind: "text" | "file"; mode: 1 | 2; createdBy: "mcp" | "panel";
  expiresAt: number; maxAttempts: number; verifier: string | null; sizeBucket: number; data: Uint8Array;
};
export type LinkRow = {
  id: string; label: string; kind: string; mode: number; state: LinkState; createdBy: string;
  createdAt: number; expiresAt: number; viewedAt: number | null; endedAt: number | null;
  attempts: number; maxAttempts: number; sizeBucket: number;
};
export type ConsumeResult =
  | { result: "ok"; data: Uint8Array; expiresAt: number; mode: number }
  | { result: "wrong"; remaining: number }
  | { result: "unavailable" };

const nowS = () => Math.floor(Date.now() / 1000);

export async function createLink(db: Db, l: NewLink, now = nowS()): Promise<void> {
  await db.$transaction([
    db.link.create({
      data: {
        id: l.id, label: l.label, kind: l.kind, mode: l.mode, state: "pending", createdBy: l.createdBy,
        createdAt: now, expiresAt: l.expiresAt, attempts: 0, maxAttempts: l.maxAttempts,
        verifier: l.verifier, sizeBucket: l.sizeBucket,
      },
    }),
    db.secretBlob.create({ data: { id: l.id, data: Buffer.from(l.data) } }),
  ]);
}

function view(r: { state: string; expiresAt: number } & Record<string, unknown>, now: number): LinkRow {
  const { verifier: _v, ...rest } = r as Record<string, unknown>;
  void _v;
  const state = r.state === "pending" && r.expiresAt <= now ? "expired" : r.state;
  return { ...(rest as unknown as LinkRow), state: state as LinkState };
}

export async function getLink(db: Db, id: string, now = nowS()): Promise<LinkRow | null> {
  const r = await db.link.findUnique({ where: { id } });
  return r ? view(r, now) : null;
}

export async function listLinks(db: Db, opts: { state?: LinkState; limit?: number }, now = nowS()): Promise<LinkRow[]> {
  const rows = await db.link.findMany({ orderBy: { createdAt: "desc" }, take: 500 });
  const out = rows.map((r) => view(r, now)).filter((r) => !opts.state || r.state === opts.state);
  return out.slice(0, Math.min(opts.limit ?? 100, 100));
}

/**
 * The one-time consume. Step 1 is ONE statement: the blob row is deleted and returned only if the link
 * is pending, unexpired, under its attempt limit and (passphrase mode) the proof hash matches.
 * Parallel callers: SQLite serialises writers, so exactly one DELETE ... RETURNING yields a row.
 */
export async function consume(db: Db, id: string, verifier: string | null, now = nowS()): Promise<ConsumeResult> {
  const rows = await db.$queryRaw<{ data: Uint8Array }[]>`
    DELETE FROM SecretBlob WHERE id = ${id} AND EXISTS (
      SELECT 1 FROM Link WHERE Link.id = ${id} AND state = 'pending' AND expiresAt > ${now}
        AND attempts < maxAttempts AND (verifier IS NULL OR verifier = ${verifier}))
    RETURNING data`;
  if (rows.length === 1) {
    const meta = await db.link.update({ where: { id }, data: { state: "viewed", viewedAt: now, endedAt: now }, select: { expiresAt: true, mode: true } });
    return { result: "ok", data: new Uint8Array(rows[0].data), expiresAt: meta.expiresAt, mode: meta.mode };
  }
  // Wrong or missing proof on a live passphrase link: count the attempt atomically.
  const att = await db.$queryRaw<{ attempts: number; maxAttempts: number }[]>`
    UPDATE Link SET attempts = attempts + 1
    WHERE id = ${id} AND state = 'pending' AND expiresAt > ${now} AND verifier IS NOT NULL AND attempts < maxAttempts
    RETURNING attempts, maxAttempts`;
  if (att.length !== 1) return { result: "unavailable" };
  const attempts = Number(att[0].attempts);
  const max = Number(att[0].maxAttempts);
  if (attempts >= max) {
    await wipeBlob(db, id);
    await db.$executeRaw`UPDATE Link SET state = 'burned', endedAt = ${now} WHERE id = ${id} AND state = 'pending'`;
    await audit(db, { actor: "recipient", action: "burn", linkId: id, outcome: "attempts_exhausted" });
    return { result: "wrong", remaining: 0 };
  }
  return { result: "wrong", remaining: max - attempts };
}

async function wipeBlob(db: Db, id: string): Promise<void> {
  await db.$executeRaw`UPDATE SecretBlob SET data = zeroblob(length(data)) WHERE id = ${id}`;
  await db.$executeRaw`DELETE FROM SecretBlob WHERE id = ${id}`;
}

export async function revoke(db: Db, id: string, actor: string, now = nowS()): Promise<boolean> {
  const n = await db.$executeRaw`UPDATE Link SET state = 'revoked', endedAt = ${now} WHERE id = ${id} AND state = 'pending'`;
  if (n !== 1) return false;
  await wipeBlob(db, id);
  const l = await db.link.findUnique({ where: { id }, select: { label: true, kind: true } });
  await audit(db, { actor, action: "revoke", linkId: id, label: l?.label, kind: l?.kind, outcome: "ok" });
  return true;
}

/** Marks overdue pending links expired and overwrites + deletes their ciphertext. */
export async function sweepExpired(db: Db, now = nowS()): Promise<number> {
  const due = await db.link.findMany({ where: { state: "pending", expiresAt: { lte: now } }, select: { id: true } });
  for (const { id } of due) {
    await db.$executeRaw`UPDATE Link SET state = 'expired', endedAt = expiresAt WHERE id = ${id} AND state = 'pending'`;
    await wipeBlob(db, id);
  }
  // orphans (e.g. crash after consume): any blob whose link is not pending
  await db.$executeRaw`UPDATE SecretBlob SET data = zeroblob(length(data)) WHERE id IN (SELECT id FROM Link WHERE state <> 'pending')`;
  await db.$executeRaw`DELETE FROM SecretBlob WHERE id IN (SELECT id FROM Link WHERE state <> 'pending')`;
  return due.length;
}

export async function purgeRetention(db: Db, days: number, now = nowS()): Promise<void> {
  const cutoff = now - days * 86400;
  await db.$executeRaw`DELETE FROM Link WHERE state <> 'pending' AND endedAt IS NOT NULL AND endedAt < ${cutoff}`;
  await db.$executeRaw`DELETE FROM AuditEvent WHERE ts < ${cutoff}`;
  await db.$executeRaw`DELETE FROM Session WHERE expiresAt < ${now}`;
  await db.$executeRaw`DELETE FROM Approval WHERE expiresAt < ${now - 3600}`;
  await db.$executeRaw`DELETE FROM LoginFailure WHERE first < ${now - 86400}`;
}

/** Truncating checkpoint + VACUUM (weekly) so freed pages and WAL frames do not linger. */
export async function compact(db: Db): Promise<void> {
  await db.$queryRawUnsafe("PRAGMA wal_checkpoint(TRUNCATE)");
  await db.$executeRawUnsafe("VACUUM");
}

export async function countActive(db: Db, now = nowS()): Promise<number> {
  return db.link.count({ where: { state: "pending", expiresAt: { gt: now } } });
}

export async function countCreatesSince(db: Db, since: number): Promise<number> {
  return db.auditEvent.count({ where: { action: "create", outcome: "ok", ts: { gte: since } } });
}

export type AuditIn = { actor: string; action: string; linkId?: string | null; label?: string | null; kind?: string | null; outcome: string };
export async function audit(db: Db, e: AuditIn, now = nowS()): Promise<void> {
  await db.auditEvent.create({ data: { ts: now, actor: e.actor, action: e.action, linkId: e.linkId ?? null, label: e.label ?? null, kind: e.kind ?? null, outcome: e.outcome } });
}

export async function listAudit(db: Db, limit = 100) {
  return db.auditEvent.findMany({ orderBy: { id: "desc" }, take: Math.min(limit, 500) });
}

// ---- approvals (persisted, payload-hash bound, single use) ----
export async function createApproval(db: Db, payloadHash: string, summary: string, ttlSeconds: number, now = nowS()): Promise<string> {
  const id = randomBytes(16).toString("base64url");
  await db.approval.create({ data: { id, payloadHash, summary, state: "pending", createdAt: now, expiresAt: now + ttlSeconds } });
  return id;
}
export async function decideApproval(db: Db, id: string, approve: boolean): Promise<boolean> {
  const n = await db.$executeRaw`UPDATE Approval SET state = ${approve ? "approved" : "denied"} WHERE id = ${id} AND state = 'pending'`;
  return n === 1;
}
export type UseApproval = "ok" | "not_approved" | "hash_mismatch" | "expired" | "not_found_or_used";
export async function useApproval(db: Db, id: string, payloadHash: string, now = nowS()): Promise<UseApproval> {
  const a = await db.approval.findUnique({ where: { id } });
  if (!a || a.state === "used" || a.state === "denied") return "not_found_or_used";
  if (a.expiresAt <= now) return "expired";
  if (a.state !== "approved") return "not_approved";
  if (a.payloadHash !== payloadHash) return "hash_mismatch";
  // single-use: the transition approved -> used is one statement
  const n = await db.$executeRaw`UPDATE Approval SET state = 'used' WHERE id = ${id} AND state = 'approved' AND payloadHash = ${payloadHash} AND expiresAt > ${now}`;
  return n === 1 ? "ok" : "not_found_or_used";
}
export async function listApprovals(db: Db, now = nowS()) {
  return db.approval.findMany({ where: { state: "pending", expiresAt: { gt: now } }, orderBy: { createdAt: "desc" }, take: 50 });
}
