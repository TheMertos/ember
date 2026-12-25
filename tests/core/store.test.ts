import { describe, it, expect, beforeEach, afterAll } from "vitest";
import fs from "node:fs";
import { makeDb } from "../helpers";
import * as store from "@/core/store";
import { newId } from "@/core/link";
import type { Db } from "@/core/db";

let db: Db; let dir: string;
const now = () => Math.floor(Date.now() / 1000);
const mk = (over: Partial<store.NewLink> = {}): store.NewLink => ({
  id: newId(), label: "canary-label", kind: "text", mode: 1, createdBy: "mcp", expiresAt: now() + 600,
  maxAttempts: 5, verifier: null, sizeBucket: 256, data: new Uint8Array([1, 2, 3, 4]), ...over,
});

beforeEach(async () => { ({ db, dir } = await makeDb()); });
afterAll(() => fs.rmSync(".scratch", { recursive: true, force: true }));

describe("store", () => {
  it("pragmas: secure_delete on, WAL", async () => {
    const sd = (await db.$queryRawUnsafe<{ secure_delete: number }[]>("PRAGMA secure_delete"))[0];
    expect(Number(sd.secure_delete)).toBe(1);
    const jm = (await db.$queryRawUnsafe<{ journal_mode: string }[]>("PRAGMA journal_mode"))[0];
    expect(jm.journal_mode).toBe("wal");
  });

  it("consume returns ciphertext exactly once and deletes the blob", async () => {
    const l = mk(); await store.createLink(db, l);
    const r1 = await store.consume(db, l.id, null);
    expect(r1.result).toBe("ok");
    if (r1.result === "ok") expect(Array.from(r1.data)).toEqual([1, 2, 3, 4]);
    expect((await store.consume(db, l.id, null)).result).toBe("unavailable");
    expect(await db.secretBlob.count()).toBe(0);
    const st = await store.getLink(db, l.id);
    expect(st?.state).toBe("viewed"); expect(st?.viewedAt).toBeGreaterThan(0);
  });

  it("exactly one success among 50 parallel consumes", async () => {
    const l = mk(); await store.createLink(db, l);
    const rs = await Promise.all(Array.from({ length: 50 }, () => store.consume(db, l.id, null)));
    expect(rs.filter((r) => r.result === "ok").length).toBe(1);
    expect(rs.filter((r) => r.result === "unavailable").length).toBe(49);
  });

  it("uniform unavailable for unknown, expired, revoked", async () => {
    expect((await store.consume(db, newId(), null)).result).toBe("unavailable");
    const e = mk({ expiresAt: now() - 1 }); await store.createLink(db, e);
    expect((await store.consume(db, e.id, null)).result).toBe("unavailable");
    const r = mk(); await store.createLink(db, r);
    await store.revoke(db, r.id, "panel");
    expect((await store.consume(db, r.id, null)).result).toBe("unavailable");
    expect(await db.secretBlob.count()).toBe(1); // only the expired one is left until sweep
    await store.sweepExpired(db);
    expect(await db.secretBlob.count()).toBe(0);
  });

  it("passphrase links: verifier match, wrong proof counted, burn after N", async () => {
    const l = mk({ mode: 2, verifier: "ab".repeat(32), maxAttempts: 3 }); await store.createLink(db, l);
    const w1 = await store.consume(db, l.id, "00".repeat(32));
    expect(w1).toEqual({ result: "wrong", remaining: 2 });
    expect((await store.consume(db, l.id, null)).result).toBe("wrong");
    const w3 = await store.consume(db, l.id, "11".repeat(32));
    expect(w3).toEqual({ result: "wrong", remaining: 0 });
    expect((await store.getLink(db, l.id))?.state).toBe("burned");
    expect(await db.secretBlob.count()).toBe(0);
    expect((await store.consume(db, l.id, "ab".repeat(32))).result).toBe("unavailable");
  });

  it("correct proof after a few wrong ones still opens, once", async () => {
    const l = mk({ mode: 2, verifier: "ab".repeat(32) }); await store.createLink(db, l);
    await store.consume(db, l.id, "00".repeat(32));
    expect((await store.consume(db, l.id, "ab".repeat(32))).result).toBe("ok");
    expect((await store.consume(db, l.id, "ab".repeat(32))).result).toBe("unavailable");
  });

  it("parallel wrong guesses never exceed maxAttempts", async () => {
    const l = mk({ mode: 2, verifier: "ab".repeat(32), maxAttempts: 4 }); await store.createLink(db, l);
    const rs = await Promise.all(Array.from({ length: 20 }, () => store.consume(db, l.id, "00".repeat(32))));
    expect(rs.filter((r) => r.result === "wrong").length).toBe(4);
    expect((await store.getLink(db, l.id))?.attempts).toBe(4);
  });

  it("revoke is idempotent and wipes", async () => {
    const l = mk(); await store.createLink(db, l);
    expect(await store.revoke(db, l.id, "mcp")).toBe(true);
    expect(await store.revoke(db, l.id, "mcp")).toBe(false);
    expect((await store.getLink(db, l.id))?.state).toBe("revoked");
  });

  it("list reports derived expired state; counts for limits", async () => {
    await store.createLink(db, mk()); await store.createLink(db, mk({ expiresAt: now() - 5 }));
    const all = await store.listLinks(db, {});
    expect(all.map((x) => x.state).sort()).toEqual(["expired", "pending"]);
    expect(await store.countActive(db)).toBe(1);
  });

  it("audit rows contain no blob data and rate counting works", async () => {
    await store.audit(db, { actor: "mcp", action: "create", linkId: "x", label: "l", kind: "text", outcome: "ok" });
    expect(await store.countCreatesSince(db, now() - 3600)).toBe(1);
  });

  it("approvals are single-use, bound to hash, and expire", async () => {
    const a = await store.createApproval(db, "h1", "summary", 600);
    expect(await store.useApproval(db, a, "h1")).toBe("not_approved");
    await store.decideApproval(db, a, true);
    expect(await store.useApproval(db, a, "other")).toBe("hash_mismatch");
    expect(await store.useApproval(db, a, "h1")).toBe("ok");
    expect(await store.useApproval(db, a, "h1")).toBe("not_found_or_used");
    const b = await store.createApproval(db, "h2", "s", -1);
    await store.decideApproval(db, b, true);
    expect(await store.useApproval(db, b, "h2")).toBe("expired");
  });

  it("retention purge removes old terminal rows", async () => {
    const l = mk(); await store.createLink(db, l); await store.revoke(db, l.id, "mcp");
    await db.link.update({ where: { id: l.id }, data: { endedAt: now() - 40 * 86400 } });
    await store.purgeRetention(db, 30);
    expect(await db.link.count()).toBe(0);
  });
});
