import type { NextConfig } from "next";
import { baseHeaders } from "./src/core/headers";

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  reactStrictMode: true,
  outputFileTracingRoot: process.cwd(),
  images: { unoptimized: true }, // no image routes; keeps sharp/libvips (LGPL) out of the build
  outputFileTracingExcludes: { "*": ["node_modules/@img/**", "node_modules/sharp/**"] },
  serverExternalPackages: ["better-sqlite3", "@prisma/adapter-better-sqlite3"],
  // Static chunks carry no secrets and keep Next's immutable caching, but still get the
  // non-CSP headers (the nonce CSP and no-store are applied by src/proxy.ts to everything dynamic).
  async headers() {
    return [{ source: "/_next/static/:path*", headers: Object.entries(baseHeaders(process.env.EMBER_MODE)).map(([key, value]) => ({ key, value })) }];
  },
};

export default nextConfig;
