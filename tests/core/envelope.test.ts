
import { describe, it, expect } from "vitest";
import { createCipheriv, createDecipheriv, hkdfSync, createHash, argon2Sync, randomBytes } from "node:crypto";
import * as fc from "fast-check";
import { b64uEncode, b64uDecode } from "@/core/b64";
import { newId, newKey, newSalt, buildFragment, parseFragment, buildUrl, ID_RE } from "@/core/link";
import { deriveKeys, seal, open, encodeRecord, decodeRecord, verifierOf, argonKdf, type Record_ } from "@/core/envelope";

const rec = (s: string): Record_ => ({ kind: "text", data: new TextEncoder().encode(s) });

describe("base64url", () => {
  it("round-trips arbitrary bytes", () => {
    fc.assert(fc.property(fc.uint8Array({ maxLength: 200 }), (u) => {
      expect(Array.from(b64uDecode(b64uEncode(u)))).toEqual(Array.from(u));
    }));
  });
  it("rejects non-canonical input", () => {
    expect(() => b64uDecode("a+b/")).toThrow();
    expect(() => b64uDecode("abc=")).toThrow();
  });
});

describe("record codec", () => {
  it("round-trips text and file records with padding to buckets", () => {
    fc.assert(fc.property(fc.uint8Array({ maxLength: 2000 }), fc.string({ maxLength: 40 }), (data, name) => {
      const r: Record_ = { kind: "file", name, mime: "application/octet-stream", data };
      const enc = encodeRecord(r);
      expect(enc.length & (enc.length - 1)).toBe(0); // power of two
      expect(enc.length).toBeGreaterThanOrEqual(256);
      const back = decodeRecord(enc);
      expect(back.kind).toBe("file");
      expect(Array.from(back.data)).toEqual(Array.from(data));
      expect(back.name).toBe(name);
    }));
  });
  it("decoder never throws anything but a controlled error on garbage", () => {
    fc.assert(fc.property(fc.uint8Array({ maxLength: 600 }), (u) => {
      try { decodeRecord(u); } catch (e) { expect((e as Error).message).toBe("bad_record"); }
    }), { numRuns: 500 });
  });
});

describe("fragment parser", () => {
  it("builds and parses both modes", () => {
    const k = newKey(); const s = newSalt();
    expect(parseFragment(buildFragment(1, k))).toEqual({ mode: 1, key: k });
    expect(parseFragment(buildFragment(2, k, s))).toEqual({ mode: 2, key: k, salt: s });
  });
  it("accepts a leading # and rejects everything malformed (fuzz)", () => {
    const k = newKey();
    expect(parseFragment("#1." + k)?.mode).toBe(1);
    fc.assert(fc.property(fc.string({ maxLength: 120 }), (s) => {
      const r = parseFragment(s);
      if (r) expect(buildFragment(r.mode as 1 | 2, r.key, (r as { salt?: string }).salt)).toBe(s.replace(/^#/, ""));
    }), { numRuns: 2000 });
    expect(parseFragment("1." + k + "x")).toBeNull();
    expect(parseFragment("3." + k)).toBeNull();
    expect(parseFragment("2." + k)).toBeNull();
    expect(parseFragment("1." + k + "." + newSalt())).toBeNull();
    expect(parseFragment("")).toBeNull();
  });
  it("urls are built from the configured base only", () => {
    const id = newId();
    expect(ID_RE.test(id)).toBe(true);
    expect(buildUrl("https://ember.example.org", id, buildFragment(1, newKey()))).toMatch(/^https:\/\/ember\.example\.org\/s\/[\w-]{22}#1\.[\w-]{43}$/);
    expect(buildUrl("https://ember.example.org/", id, "1.x")).toContain("org/s/");
  });
});

describe("envelope", () => {
  const expiresAt = 1_900_000_000;
  it("plain mode round-trip", async () => {
    const id = newId(); const key = newKey();
    const k = await deriveKeys({ id, mode: 1, key });
    const sealed = await seal(k, { id, mode: 1, expiresAt }, rec("canary-πß"));
    const k2 = await deriveKeys({ id, mode: 1, key });
    const out = await open(k2, { id, mode: 1, expiresAt }, sealed);
    expect(new TextDecoder().decode(out.data)).toBe("canary-πß");
    expect(k.proof).toBeUndefined();
  });
  it("binds id, mode, expiry (AAD) and key", async () => {
    const id = newId(); const key = newKey();
    const k = await deriveKeys({ id, mode: 1, key });
    const sealed = await seal(k, { id, mode: 1, expiresAt }, rec("x"));
    await expect(open(k, { id: newId(), mode: 1, expiresAt }, sealed)).rejects.toThrow();
    await expect(open(k, { id, mode: 1, expiresAt: expiresAt + 1 }, sealed)).rejects.toThrow();
    const other = await deriveKeys({ id, mode: 1, key: newKey() });
    await expect(open(other, { id, mode: 1, expiresAt }, sealed)).rejects.toThrow();
    const tampered = sealed.slice(); tampered[20] ^= 1;
    await expect(open(k, { id, mode: 1, expiresAt }, tampered)).rejects.toThrow();
  });
  it("is interoperable with an independent node:crypto implementation (known answer)", async () => {
    const id = newId(); const key = newKey();
    const keyBytes = b64uDecode(key);
    const encKey = Buffer.from(hkdfSync("sha256", keyBytes, b64uDecode(id), "ember/v1/enc", 32));
    const nonce = randomBytes(12);
    const aad = Buffer.from(`ember/v1\n${id}\n1\n${expiresAt}`);
    const c = createCipheriv("aes-256-gcm", encKey, nonce); c.setAAD(aad);
    const ct = Buffer.concat([c.update(encodeRecord(rec("independent"))), c.final()]);
    const blob = new Uint8Array(Buffer.concat([nonce, ct, c.getAuthTag()]));
    const k = await deriveKeys({ id, mode: 1, key });
    expect(new TextDecoder().decode((await open(k, { id, mode: 1, expiresAt }, blob)).data)).toBe("independent");
    // and reverse
    const sealed = await seal(k, { id, mode: 1, expiresAt }, rec("reverse"));
    const d = createDecipheriv("aes-256-gcm", encKey, Buffer.from(sealed.subarray(0, 12)));
    d.setAAD(aad); d.setAuthTag(Buffer.from(sealed.subarray(sealed.length - 16)));
    const pt = Buffer.concat([d.update(sealed.subarray(12, sealed.length - 16)), d.final()]);
    expect(new TextDecoder().decode(decodeRecord(new Uint8Array(pt)).data)).toBe("reverse");
  });
  it("hash-wasm Argon2id equals node:crypto argon2 (cross-check)", async () => {
    const salt = randomBytes(16);
    const a = await argonKdf("canary-pass", new Uint8Array(salt));
    const b = argon2Sync("argon2id", { message: "canary-pass", nonce: salt, parallelism: 1, tagLength: 32, memory: 65536, passes: 3 });
    expect(Buffer.from(a).toString("hex")).toBe(Buffer.from(b).toString("hex"));
  }, 30000);
  it("passphrase mode: needs link key AND passphrase; verifier from proof", async () => {
    const id = newId(); const key = newKey(); const salt = newSalt();
    const k = await deriveKeys({ id, mode: 2, key, salt, passphrase: "canary-pass-1" });
    expect(k.proof).toBeDefined();
    const sealed = await seal(k, { id, mode: 2, expiresAt }, rec("pp"));
    const wrongPass = await deriveKeys({ id, mode: 2, key, salt, passphrase: "canary-pass-2" });
    await expect(open(wrongPass, { id, mode: 2, expiresAt }, sealed)).rejects.toThrow();
    expect(await verifierOf(wrongPass.proof!)).not.toBe(await verifierOf(k.proof!));
    const wrongKey = await deriveKeys({ id, mode: 2, key: newKey(), salt, passphrase: "canary-pass-1" });
    await expect(open(wrongKey, { id, mode: 2, expiresAt }, sealed)).rejects.toThrow();
    const again = await deriveKeys({ id, mode: 2, key, salt, passphrase: "canary-pass-1" });
    expect(await verifierOf(again.proof!)).toBe(await verifierOf(k.proof!));
    expect(new TextDecoder().decode((await open(again, { id, mode: 2, expiresAt }, sealed)).data)).toBe("pp");
    expect(createHash("sha256").update(k.proof!).digest("hex")).toBe(await verifierOf(k.proof!));
  }, 60000);
});
