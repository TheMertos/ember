import { json } from "@/server/http";
import { getRuntime } from "@/server/runtime";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { db } = await getRuntime();
    await db.$queryRaw`SELECT sqlite_version() AS v`;
    return json({ status: "ok", database: "ok", engine: "sqlite" });
  } catch {
    return json({ status: "error", database: "error" }, 503);
  }
}
