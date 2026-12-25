// Envelope: runs unchanged in Node and in the browser. WebCrypto primitives only;
// Argon2id comes from hash-wasm (WASM). See SPEC.md section 2.1.
import { argon2id } from "hash-wasm";
import { b64uDecode } from "./b64";

export type Record_ = { kind: "text" | "file"; name?: string; mime?: string; data: Uint8Array };
export type Aad = { id: string; mode: 1 | 2; expiresAt: number };
export type Keys = { enc: CryptoKey; proof?: Uint8Array };

export const KDF = { memorySize: 65536, iterations: 3, parallelism: 1, hashLength: 32 } as const;
const subtle = () => globalThis.crypto.subtle;
const te = new TextEncoder();
const td = new TextDecoder("utf-8", { fatal: true });

export async function argonKdf(passphrase: string, salt: Uint8Array): Promise<Uint8Array> {
  return argon2id({ password: passphrase.normalize("NFKC"), salt, ...KDF, outputType: "binary" });
}

async function hkdf(ikm: Uint8Array, salt: Uint8Array, info: string, bits: number): Promise<ArrayBuffer> {
  const base = await subtle().importKey("raw", ikm as BufferSource, "HKDF", false, ["deriveBits"]);
  return subtle().deriveBits({ name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: te.encode(info) }, base, bits);
}

export async function deriveKeys(p: { id: string; mode: 1 | 2; key: string; salt?: string; passphrase?: string }): Promise<Keys> {
  const linkKey = b64uDecode(p.key);
  if (linkKey.length !== 32) throw new Error("bad_key");
  let ikm = linkKey;
  if (p.mode === 2) {
    if (p.passphrase === undefined || !p.salt) throw new Error("passphrase_required");
    const stretched = await argonKdf(p.passphrase, b64uDecode(p.salt));
    ikm = new Uint8Array(linkKey.length + stretched.length);
    ikm.set(linkKey);
    ikm.set(stretched, linkKey.length);
  }
  const idBytes = b64uDecode(p.id);
  const encBits = await hkdf(ikm, idBytes, "ember/v1/enc", 256);
  const enc = await subtle().importKey("raw", encBits, "AES-GCM", false, ["encrypt", "decrypt"]);
  const proof = p.mode === 2 ? new Uint8Array(await hkdf(ikm, idBytes, "ember/v1/proof", 256)) : undefined;
  return { enc, proof };
}

export async function verifierOf(proof: Uint8Array): Promise<string> {
  const h = new Uint8Array(await subtle().digest("SHA-256", proof as BufferSource));
  return [...h].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const aadBytes = (a: Aad) => te.encode(`ember/v1\n${a.id}\n${a.mode}\n${a.expiresAt}`);

export async function seal(keys: Keys, aad: Aad, record: Record_): Promise<Uint8Array> {
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await subtle().encrypt({ name: "AES-GCM", iv: nonce, additionalData: aadBytes(aad) as BufferSource, tagLength: 128 }, keys.enc, encodeRecord(record) as BufferSource),
  );
  const out = new Uint8Array(12 + ct.length);
  out.set(nonce);
  out.set(ct, 12);
  return out;
}

export async function open(keys: Keys, aad: Aad, blob: Uint8Array): Promise<Record_> {
  if (blob.length < 12 + 16) throw new Error("bad_blob");
  const pt = await subtle().decrypt(
    { name: "AES-GCM", iv: blob.slice(0, 12) as BufferSource, additionalData: aadBytes(aad) as BufferSource, tagLength: 128 },
    keys.enc,
    blob.slice(12) as BufferSource,
  );
  return decodeRecord(new Uint8Array(pt));
}

// [ver u8 =1][kind u8][nameLen u16][name][mimeLen u16][mime][dataLen u32][data][zero pad to power-of-two bucket >= 256]
export function encodeRecord(r: Record_): Uint8Array {
  const name = te.encode(r.name ?? "");
  const mime = te.encode(r.mime ?? "");
  if (name.length > 255 || mime.length > 127) throw new Error("bad_record");
  const total = 2 + 2 + name.length + 2 + mime.length + 4 + r.data.length;
  let bucket = 256;
  while (bucket < total) bucket *= 2;
  const out = new Uint8Array(bucket);
  const dv = new DataView(out.buffer);
  let o = 0;
  out[o++] = 1;
  out[o++] = r.kind === "file" ? 1 : 0;
  dv.setUint16(o, name.length); o += 2;
  out.set(name, o); o += name.length;
  dv.setUint16(o, mime.length); o += 2;
  out.set(mime, o); o += mime.length;
  dv.setUint32(o, r.data.length); o += 4;
  out.set(r.data, o);
  return out;
}

export function decodeRecord(b: Uint8Array): Record_ {
  try {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let o = 0;
    if (b.length < 256 || (b.length & (b.length - 1)) !== 0 || b[o++] !== 1) throw 0;
    const kindByte = b[o++];
    if (kindByte > 1) throw 0;
    const nl = dv.getUint16(o); o += 2;
    if (o + nl > b.length) throw 0;
    const name = td.decode(b.subarray(o, o + nl)); o += nl;
    const ml = dv.getUint16(o); o += 2;
    if (o + ml > b.length) throw 0;
    const mime = td.decode(b.subarray(o, o + ml)); o += ml;
    const dl = dv.getUint32(o); o += 4;
    if (o + dl > b.length) throw 0;
    const data = b.slice(o, o + dl);
    for (let i = o + dl; i < b.length; i++) if (b[i] !== 0) throw 0;
    return kindByte === 1 ? { kind: "file", name, mime, data } : { kind: "text", data };
  } catch {
    throw new Error("bad_record");
  }
}
