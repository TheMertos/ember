import "@mantine/core/styles.css";
import "./globals.css";
import type { Metadata, Viewport } from "next";
import { cookies, headers } from "next/headers";
import { Providers, Scheme } from "@/components/Providers";
import { pickLang } from "@/lib/i18n";

export const metadata: Metadata = {
  title: "EMBER",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, colorScheme: "light dark" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const h = await headers();
  const nonce = h.get("x-nonce") ?? "";
  const lang = pickLang((await cookies()).get("ember_lang")?.value, h.get("accept-language"));
  return (
    <html lang={lang} suppressHydrationWarning>
      <head>
        <Scheme nonce={nonce} />
      </head>
      <body>
        <Providers nonce={nonce} initialLang={lang}>{children}</Providers>
      </body>
    </html>
  );
}
