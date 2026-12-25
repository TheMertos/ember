export class ApiError extends Error {
  constructor(public code: string, public status: number) {
    super(code);
  }
}
let csrf = "";
export const setCsrf = (v: string) => { csrf = v; };

export async function api<T = unknown>(path: string, opts: { method?: "GET" | "POST"; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: opts.method ?? "GET",
      credentials: "same-origin",
      headers: { ...(opts.body !== undefined ? { "content-type": "application/json" } : {}), ...(opts.method === "POST" ? { "x-ember-csrf": csrf } : {}) },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      cache: "no-store",
    });
  } catch {
    throw new ApiError("network", 0);
  }
  const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError(typeof j.error === "string" ? j.error : "unknown", res.status);
  return j as T;
}
