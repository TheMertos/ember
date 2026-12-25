import type { Metadata } from "next";
import { PanelApp } from "@/components/panel/PanelApp";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "EMBER panel", robots: { index: false, follow: false } };

export default function Page() {
  return <PanelApp initial="login" />;
}
