import { b64uEncode, b64uDecode } from "./b64";

export const ID_RE = /^[A-Za-z0-9_-]{22}$/;
const KEY_RE = /^[A-Za-z0-9_-]{43}$/;
const SALT_RE = /^[A-Za-z0-9_-]{22}$/;

function rnd(n: number): string {
  return b64uEncode(globalThis.crypto.getRandomValues(new Uint8Array(n)));
}
export const newId = () => rnd(16);
export const newKey = () => rnd(32);
export const newSalt = () => rnd(16);

export type Fragment = { mode: 1; key: string } | { mode: 2; key: string; salt: string };

/** Fragment grammar: `1.<key>` or `2.<key>.<salt>` (fragment is never sent to the server). */
export function buildFragment(mode: 1 | 2, key: string, salt?: string): string {
  return mode === 1 ? `1.${key}` : `2.${key}.${salt}`;
}

export function parseFragment(input: string): Fragment | null {
  const s = input.startsWith("#") ? input.slice(1) : input;
  const parts = s.split(".");
  if (parts[0] === "1" && parts.length === 2 && KEY_RE.test(parts[1]) && canonical(parts[1], 32)) {
    return { mode: 1, key: parts[1] };
  }
  if (parts[0] === "2" && parts.length === 3 && KEY_RE.test(parts[1]) && SALT_RE.test(parts[2]) && canonical(parts[1], 32) && canonical(parts[2], 16)) {
    return { mode: 2, key: parts[1], salt: parts[2] };
  }
  return null;
}

function canonical(s: string, len: number): boolean {
  try {
    return b64uDecode(s).length === len;
  } catch {
    return false;
  }
}

export function buildUrl(base: string, id: string, fragment: string): string {
  return `${base.replace(/\/+$/, "")}/s/${id}#${fragment}`;
}
