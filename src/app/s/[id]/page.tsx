import type { Metadata } from "next";
import { RevealView } from "@/components/RevealView";

export const dynamic = "force-dynamic";
// Generic for every id: no per-id metadata, no Open Graph, no description (preview bots learn nothing).
export const metadata: Metadata = { title: "EMBER", robots: { index: false, follow: false, nocache: true } };

export default function Page() {
  return <RevealView />;
}
