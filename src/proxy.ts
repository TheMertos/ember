import { NextResponse, type NextRequest } from "next/server";
import { baseHeaders, buildCsp, NO_STORE } from "@/core/headers";

// Per-request nonce CSP + mandatory headers on every dynamic route (pages and API).
export function proxy(req: NextRequest) {
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
  const csp = buildCsp(nonce);
  const reqHeaders = new Headers(req.headers);
  reqHeaders.set("x-nonce", nonce);
  reqHeaders.set("content-security-policy", csp);
  const res = NextResponse.next({ request: { headers: reqHeaders } });
  res.headers.set("Content-Security-Policy", csp);
  res.headers.set("Cache-Control", NO_STORE);
  for (const [k, v] of Object.entries(baseHeaders(process.env.EMBER_MODE))) res.headers.set(k, v);
  return res;
}

export const config = { matcher: ["/((?!_next/static|_next/image).*)"] };
