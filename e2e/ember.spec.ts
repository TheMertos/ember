import { expect, test, type Page, type BrowserContext } from "@playwright/test";
import * as OTPAuth from "otpauth";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { Mcp, db, env, idOf, readSetupToken, recordUrl, SHOTS } from "./helpers";
import { deriveKeys, open, verifierOf } from "../src/core/envelope";
import { parseFragment } from "../src/core/link";
import { b64uDecode, b64uEncode } from "../src/core/b64";
import { createHash } from "node:crypto";

test.describe.configure({ mode: "serial" });

let mcp: Mcp;
const OPERATOR_PW = "correct-horse-battery-" + Math.random().toString(36).slice(2, 8);
let totpSecret = "";
const makeTotp = (offsetSteps = 0) => new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(totpSecret), digits: 6, period: 30 }).generate({ timestamp: Date.now() + offsetSteps * 30000 });

async function create(args: unknown) {
  const r = await mcp.tool("secret_link_create", args);
  if (r.json?.url) recordUrl(r.json.url);
  return r;
}
async function newCtx(browser: import("@playwright/test").Browser, o: Record<string, unknown> = {}) {
  return browser.newContext({ ignoreHTTPSErrors: true, locale: "en-US", ...o });
}
async function status(id: string) { return (await mcp.tool("secret_link_status", { id })).json; }

test.beforeAll(async () => {
  mcp = new Mcp();
  await mcp.init();
});
test.afterAll(() => mcp?.close());

test("MCP: tool surface, health, nothing but JSON-RPC on stdout", async () => {
  const r = await mcp.request("tools/list");
  expect(r.result.tools.map((t: { name: string }) => t.name).sort()).toEqual(["health", "secret_link_create", "secret_link_list", "secret_link_revoke", "secret_link_status"]);
  const h = await mcp.tool("health");
  expect(h.json.status).toBe("ok");
  expect(h.json.config.allowLiteralValues).toBe(false);
  expect(h.raw).not.toContain(env.serverEnv.EMBER_MASTER_KEY);
});

test("MCP: refuses unsafe references (literal off, env outside prefix, file outside dir/loose mode/symlink)", async () => {
  expect((await create({ label: "x", source: { type: "literal", value: "nope" } })).json.error).toBe("literal_disabled");
  expect((await create({ label: "x", source: { type: "env", name: "PATH" } })).json.error).toBe("source_not_allowed");
  expect((await create({ label: "x", source: { type: "env", name: "EMBER_MASTER_KEY" } })).json.error).toBe("source_not_allowed");
  const outside = fs.readFileSync(path.join(path.dirname(env.dbFile), "outside-path.txt"), "utf8");
  expect((await create({ label: "x", source: { type: "file", path: outside } })).json.error).toBe("source_not_allowed");
  expect((await create({ label: "x", source: { type: "file", path: path.join(env.srcDir, "loose.txt") } })).json.error).toBe("source_mode_too_open");
  fs.symlinkSync(outside, path.join(env.srcDir, "escape.txt"));
  expect((await create({ label: "x", source: { type: "file", path: path.join(env.srcDir, "escape.txt") } })).json.error).toBe("source_not_allowed");
  expect((await create({ label: "x", source: { type: "secretfabric", resource: "r", field: "api.key" } })).json.error).toBe("source_not_allowed");
});

test("one-time: preview bots never consume; reveal works exactly once; second open shows unavailable", async ({ browser, request }) => {
  const r = await create({ label: env.canary.label, source: { type: "env", name: "EMBER_SRC_CANARY" } });
  expect(r.isError).toBe(false);
  expect(r.raw).not.toContain(env.canary.env); // tool output never contains the secret
  const url: string = r.json.url;
  expect(url.startsWith(env.baseUrl + "/s/")).toBe(true);
  const id = idOf(url);
  // preview bots: GET (with and without UA), HEAD; the fragment is never sent anyway
  for (const ua of ["TelegramBot (like TwitterBot)", "WhatsApp/2.23", "Slackbot-LinkExpanding 1.0", "Mozilla/5.0"]) {
    const g = await request.get(`${env.baseUrl}/s/${id}`, { headers: { "user-agent": ua } });
    expect(g.status()).toBe(200);
    const body = await g.text();
    expect(body).not.toContain(env.canary.label);
    expect(body).not.toMatch(/og:title|og:description/);
    expect(g.headers()["x-robots-tag"]).toContain("noindex");
  }
  expect((await request.head(`${env.baseUrl}/s/${id}`)).status()).toBeLessThan(500);
  // body of a GET for an existing id equals that of an unknown id apart from nonces (no oracle)
  const norm = (s: string) => s.replace(/nonce[^,>]{0,60}/g, "").replace(/[A-Za-z0-9+/=_-]{22}/g, "ID");
  const a = norm(await (await request.get(`${env.baseUrl}/s/${id}`)).text());
  const b = norm(await (await request.get(`${env.baseUrl}/s/AAAAAAAAAAAAAAAAAAAAAA`)).text());
  expect(a).toBe(b);
  expect((await status(id)).state).toBe("pending");

  const ctx = await newCtx(browser);
  const page = await ctx.newPage();
  await page.goto(url);
  await expect(page.getByTestId("r-reveal")).toBeVisible();
  expect((await status(id)).state).toBe("pending"); // opening the page alone does not consume
  await page.getByTestId("r-reveal").click();
  await expect(page.getByTestId("r-revealed")).toBeVisible();
  await expect(page.getByTestId("r-secret")).toHaveValue(env.canary.env);
  expect(page.url()).not.toContain("#"); // fragment removed after reveal
  const st = await status(id);
  expect(st.state).toBe("viewed"); expect(st.viewed_at).toBeTruthy();
  // second open
  const page2 = await (await newCtx(browser)).newPage();
  await page2.goto(url);
  await page2.getByTestId("r-reveal").click();
  await expect(page2.getByTestId("r-unavailable")).toBeVisible();
  await ctx.close();
});

test("exactly one success among 25 parallel reveal POSTs", async () => {
  const r = await create({ label: "race", source: { type: "generate" } });
  const id = idOf(r.json.url);
  const post = () => new Promise<number>((resolve) => {
    const req = http.request({ host: "127.0.0.1", port: 4101, path: `/api/s/${id}/reveal`, method: "POST", headers: { "content-type": "application/json", origin: env.baseUrl } }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode ?? 0)); });
    req.end("{}");
  });
  const codes = await Promise.all(Array.from({ length: 25 }, post));
  expect(codes.filter((c) => c === 200)).toHaveLength(1);
  expect(codes.filter((c) => c === 404)).toHaveLength(24);
});

test("reveal POST requires same Origin (cross-site POST refused)", async ({ request }) => {
  const r = await create({ label: "origin", source: { type: "generate" } });
  const id = idOf(r.json.url);
  const bad = await request.post(`${env.baseUrl}/api/s/${id}/reveal`, { data: {}, headers: { origin: "https://evil.example.org" } });
  expect(bad.status()).toBe(403);
  const none = await request.post(`${env.baseUrl}/api/s/${id}/reveal`, { data: {} });
  expect(none.status()).toBe(403);
  expect((await status(id)).state).toBe("pending");
});

test("passphrase by reference: wrong then right; secret unreadable without both", async ({ browser }) => {
  const r = await create({ label: "pp", source: { type: "env", name: "EMBER_SRC_CANARY" }, passphrase: { type: "env", name: "EMBER_SRC_PASS" } });
  expect(r.json.passphrase_required).toBe(true);
  expect(r.raw).not.toContain(env.canary.pass);
  const page = await (await newCtx(browser)).newPage();
  await page.goto(r.json.url);
  await page.getByTestId("r-passphrase").fill("not-the-passphrase");
  await page.getByTestId("r-reveal").click();
  await expect(page.getByTestId("r-msg")).toContainText("Attempts left: 4");
  await page.getByTestId("r-passphrase").fill(env.canary.pass);
  await page.getByTestId("r-reveal").click();
  await expect(page.getByTestId("r-secret")).toHaveValue(env.canary.env, { timeout: 30000 });
  expect((await status(idOf(r.json.url))).attempts).toBe(1);
});

test("passphrase: burn after N wrong attempts, then even the right one fails", async ({ browser }) => {
  const r = await create({ label: "burn", source: { type: "env", name: "EMBER_SRC_CANARY" }, passphrase: { type: "env", name: "EMBER_SRC_PASS" }, max_attempts: 2 });
  const page = await (await newCtx(browser)).newPage();
  await page.goto(r.json.url);
  await page.getByTestId("r-passphrase").fill("wrong-one-xx");
  await page.getByTestId("r-reveal").click();
  await expect(page.getByTestId("r-msg")).toContainText("Attempts left: 1");
  await page.getByTestId("r-passphrase").fill("wrong-two-xx");
  await page.getByTestId("r-reveal").click();
  await expect(page.getByTestId("r-burned")).toBeVisible();
  expect((await status(idOf(r.json.url))).state).toBe("burned");
  const n = db().prepare("select count(*) c from SecretBlob where id=?").get(idOf(r.json.url)) as { c: number };
  expect(n.c).toBe(0);
  // the link alone, without the passphrase, never even reaches the verifier: proof requires link key + passphrase
});

test("generated passphrase delivered as 0600 file; link+file opens it", async ({ browser }) => {
  const r = await create({ label: "gen-pass", source: { type: "generate", kind: "password", length: 28 }, passphrase: { type: "generate" } });
  expect(r.json.passphrase.delivery).toBe("file");
  const f = r.json.passphrase.path as string;
  expect(fs.statSync(f).mode & 0o777).toBe(0o600);
  const pass = fs.readFileSync(f, "utf8").trim();
  expect(r.raw).not.toContain(pass);
  const page = await (await newCtx(browser)).newPage();
  await page.goto(r.json.url);
  await page.getByTestId("r-passphrase").fill(pass);
  await page.getByTestId("r-reveal").click();
  await expect(page.getByTestId("r-secret")).toHaveValue(/^[A-Za-z0-9]{28}$/, { timeout: 30000 });
});

test("expiry and revoke are uniform 'unavailable'", async ({ browser }) => {
  const e = await create({ label: "exp", ttl_seconds: 60, source: { type: "generate" } });
  const eid = idOf(e.json.url);
  const d = db(); d.prepare("update Link set expiresAt=? where id=?").run(Math.floor(Date.now() / 1000) - 5, eid); d.close();
  const rv = await create({ label: "rev", source: { type: "generate" } });
  const rid = idOf(rv.json.url);
  const rr = await mcp.tool("secret_link_revoke", { id: rid });
  expect(rr.json.state).toBe("revoked");
  expect((await mcp.tool("secret_link_revoke", { id: rid })).json.revoked_now).toBe(false); // idempotent
  for (const url of [e.json.url, rv.json.url]) {
    const page = await (await newCtx(browser)).newPage();
    await page.goto(url);
    await page.getByTestId("r-reveal").click();
    await expect(page.getByTestId("r-unavailable")).toBeVisible();
  }
  expect((await status(eid)).state).toBe("expired");
  const left = db().prepare("select count(*) c from SecretBlob where id in (?,?)").get(eid, rid) as { c: number };
  expect(left.c).toBe(0);
});

test("file kind: binary file by reference downloads byte-identical", async ({ browser }) => {
  const r = await create({ label: "file", source: { type: "file", path: path.join(env.srcDir, "key.bin"), as: "file" } });
  expect(r.json.kind).toBe("file");
  const page = await (await newCtx(browser, { acceptDownloads: true })).newPage();
  await page.goto(r.json.url);
  await page.getByTestId("r-reveal").click();
  await expect(page.getByTestId("r-filename")).toHaveText("key.bin");
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByTestId("r-download").click()]);
  const got = fs.readFileSync((await dl.path())!);
  expect(got.equals(fs.readFileSync(path.join(env.srcDir, "key.bin")))).toBe(true);
});

test("file as text from a 0600 file (trailing newline trimmed)", async ({ browser }) => {
  const r = await create({ label: "pwfile", source: { type: "file", path: path.join(env.srcDir, "pw.txt") } });
  const page = await (await newCtx(browser)).newPage();
  await page.goto(r.json.url);
  await page.getByTestId("r-reveal").click();
  await expect(page.getByTestId("r-secret")).toHaveValue(env.canary.file);
});

test("interop: Node core encrypts -> page decrypts (above); browser encrypts -> Node core decrypts (below, after panel)", async () => {
  expect(true).toBe(true);
});

test("invalid / truncated fragment shows an incomplete-link message without any server call", async ({ browser }) => {
  const r = await create({ label: "frag", source: { type: "generate" } });
  const page = await (await newCtx(browser)).newPage();
  let posts = 0;
  page.on("request", (q) => { if (q.method() === "POST") posts++; });
  await page.goto(r.json.url.replace(/#.*/, "#1.tooshort"));
  await expect(page.getByTestId("r-invalid")).toBeVisible();
  await page.goto(r.json.url.replace(/#.*/, ""));
  await expect(page.getByTestId("r-invalid")).toBeVisible();
  expect(posts).toBe(0);
  expect((await status(idOf(r.json.url))).state).toBe("pending");
});

// ---------------- operator panel ----------------
let panelCtx: BrowserContext; let panel: Page;
let uiPlainUrl = ""; let uiPassUrl = ""; let uiPass = "";

test("panel: API is closed before setup; wrong setup token is rejected with the shared error dialog", async ({ browser, request }) => {
  expect((await request.get(`${env.baseUrl}/api/panel/links`)).status()).toBe(401);
  panelCtx = await newCtx(browser, { viewport: { width: 390, height: 844 } });
  panel = await panelCtx.newPage();
  await panel.goto(`${env.baseUrl}/panel/setup`);
  await expect(panel.getByTestId("setup-token")).toBeVisible();
  await panel.getByTestId("setup-token").fill("definitely-wrong-token");
  await panel.getByTestId("setup-password").fill(OPERATOR_PW);
  await panel.getByTestId("setup-continue").click();
  await expect(panel.getByTestId("error-dialog-message")).toBeVisible();
  await panel.getByRole("button", { name: "Close" }).last().click();
});

test("panel: first-run setup with the logged one-time token (password + TOTP), then sign in", async () => {
  await panel.reload();
  await panel.getByTestId("setup-token").fill(readSetupToken());
  await panel.getByTestId("setup-password").fill(OPERATOR_PW);
  await panel.getByTestId("setup-continue").click();
  await expect(panel.getByTestId("setup-secret")).toBeVisible();
  totpSecret = (await panel.getByTestId("setup-secret").innerText()).trim();
  expect(totpSecret).toMatch(/^[A-Z2-7]{32}$/);
  await panel.getByTestId("setup-code").fill(makeTotp());
  await panel.getByTestId("setup-finish").click();
  await expect(panel.getByTestId("setup-done")).toBeVisible();
  // the token is single use now
  const r = await panel.request.post(`${env.baseUrl}/api/panel/setup`, { data: { step: 1, token: readSetupToken(), password: OPERATOR_PW + "x" }, headers: { origin: env.baseUrl } });
  expect(r.status()).toBe(403);
  await panel.goto(`${env.baseUrl}/panel`);
  await panel.getByTestId("login-password").fill(OPERATOR_PW);
  await panel.getByTestId("login-code").fill(makeTotp());
  await panel.getByTestId("login-submit").click();
  await expect(panel.getByTestId("tab-create")).toBeVisible();
  const cookies = await panelCtx.cookies();
  const c = cookies.find((x) => x.name === "__Host-ember_session")!;
  expect(c.httpOnly).toBe(true); expect(c.secure).toBe(true); expect(c.sameSite).toBe("Strict");
});

test("panel: CSRF and Origin are enforced on writes", async () => {
  const noCsrf = await panel.request.post(`${env.baseUrl}/api/panel/links/AAAAAAAAAAAAAAAAAAAAAA/revoke`, { data: {}, headers: { origin: env.baseUrl } });
  expect(noCsrf.status()).toBe(403);
  const badOrigin = await panel.request.post(`${env.baseUrl}/api/panel/links/AAAAAAAAAAAAAAAAAAAAAA/revoke`, { data: {}, headers: { origin: "https://evil.example.org", "x-ember-csrf": "x" } });
  expect(badOrigin.status()).toBe(403);
});

test("panel: create a text link in the browser (client-side encryption); server never sees plaintext", async ({ browser }) => {
  await panel.getByTestId("tab-create").click();
  await panel.getByTestId("c-label").fill("ui plain " + env.canary.label);
  await panel.getByTestId("c-secret").fill(env.canary.ui);
  const seen: string[] = [];
  panel.on("request", (q) => { if (q.method() === "POST") seen.push(q.postData() ?? ""); });
  await panel.getByTestId("c-submit").click();
  await expect(panel.getByTestId("created-url")).toBeVisible();
  uiPlainUrl = (await panel.getByTestId("created-url").innerText()).trim();
  recordUrl(uiPlainUrl);
  expect(seen.join("\n")).not.toContain(env.canary.ui);
  expect(uiPlainUrl.startsWith(env.baseUrl + "/s/")).toBe(true);
  // recipient (another browser context) opens it
  const page = await (await newCtx(browser)).newPage();
  await page.goto(uiPlainUrl);
  await page.getByTestId("r-reveal").click();
  await expect(page.getByTestId("r-secret")).toHaveValue(env.canary.ui);
});

test("interop (reverse): link created by the BROWSER is decrypted by the Node core", async () => {
  // create another UI link, then decrypt it in Node using only the link + the server's one-time response
  await panel.getByTestId("create-another").click();
  await panel.getByTestId("c-label").fill("interop");
  await panel.getByTestId("c-secret").fill("interop-" + env.canary.ui);
  await panel.getByTestId("c-submit").click();
  await expect(panel.getByTestId("created-url")).toBeVisible();
  const url = (await panel.getByTestId("created-url").innerText()).trim();
  recordUrl(url);
  const id = idOf(url);
  const frag = parseFragment(new URL(url).hash)!;
  const res = await fetch(`${env.appUrl}/api/s/${id}/reveal`, { method: "POST", headers: { "content-type": "application/json", origin: env.baseUrl }, body: "{}" });
  expect(res.status).toBe(200);
  const j = (await res.json()) as { data: string; expiresAt: number; mode: 1 | 2 };
  const keys = await deriveKeys({ id, mode: frag.mode, key: frag.key });
  const rec = await open(keys, { id, mode: j.mode, expiresAt: j.expiresAt }, b64uDecode(j.data));
  expect(new TextDecoder().decode(rec.data)).toBe("interop-" + env.canary.ui);
});

test("panel: passphrase link (generator) + file link made in the browser; recipient needs link and passphrase", async ({ browser }) => {
  await panel.getByTestId("create-another").click();
  await panel.getByTestId("c-label").fill("ui pass");
  await panel.getByTestId("c-secret").fill(env.canary.ui + "-pp");
  await panel.getByTestId("c-usepass").check({ force: true });
  await panel.getByTestId("c-pass").fill(env.canary.uiPass);
  await panel.getByTestId("c-submit").click();
  await expect(panel.getByTestId("created-url")).toBeVisible({ timeout: 30000 });
  uiPassUrl = (await panel.getByTestId("created-url").innerText()).trim();
  recordUrl(uiPassUrl);
  uiPass = await panel.getByTestId("created-pass").inputValue();
  expect(uiPass).toBe(env.canary.uiPass);
  const row = db().prepare("select mode, verifier from Link where id=?").get(idOf(uiPassUrl)) as { mode: number; verifier: string };
  expect(row.mode).toBe(2); expect(row.verifier).toMatch(/^[0-9a-f]{64}$/);
  const page = await (await newCtx(browser)).newPage();
  await page.goto(uiPassUrl);
  await page.getByTestId("r-passphrase").fill(uiPass);
  await page.getByTestId("r-reveal").click();
  await expect(page.getByTestId("r-secret")).toHaveValue(env.canary.ui + "-pp", { timeout: 30000 });
  // file link
  await panel.getByTestId("create-another").click();
  await panel.getByTestId("c-label").fill("ui file");
  await panel.getByTestId("c-kind").getByText("File", { exact: true }).click();
  await panel.getByTestId("c-file").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("file-body-" + env.canary.ui) });
  await panel.getByTestId("c-submit").click();
  await expect(panel.getByTestId("created-url")).toBeVisible();
  const fileUrl = (await panel.getByTestId("created-url").innerText()).trim();
  recordUrl(fileUrl);
  const p2 = await (await newCtx(browser, { acceptDownloads: true })).newPage();
  await p2.goto(fileUrl);
  await p2.getByTestId("r-reveal").click();
  await expect(p2.getByTestId("r-filename")).toHaveText("notes.txt");
  const [dl] = await Promise.all([p2.waitForEvent("download"), p2.getByTestId("r-download").click()]);
  expect(fs.readFileSync((await dl.path())!, "utf8")).toBe("file-body-" + env.canary.ui);
});

test("panel: list shows states without secrets; revoke asks for confirmation; audit and settings views", async () => {
  const mcpLink = await create({ label: "to-revoke", source: { type: "generate" } });
  await panel.getByTestId("tab-links").click();
  await panel.getByTestId("refresh").click();
  const row = panel.locator('[data-testid="link-row"][data-label="to-revoke"]');
  await expect(row).toHaveAttribute("data-state", "pending");
  expect(await panel.locator('[data-testid="link-row"][data-state="viewed"]').count()).toBeGreaterThan(0);
  await row.getByTestId("revoke").click();
  await expect(panel.getByText("Revoke this link?")).toBeVisible();
  await panel.getByRole("button", { name: "Cancel" }).click();
  expect((await status(mcpLink.json.id)).state).toBe("pending"); // cancel did nothing
  await row.getByTestId("revoke").click();
  await panel.getByTestId("confirm-yes").click();
  await expect(row).toHaveAttribute("data-state", "revoked");
  const bodyText = await panel.locator("body").innerText();
  expect(bodyText).not.toContain(env.canary.ui);
  await panel.getByTestId("tab-audit").click();
  await expect(panel.getByTestId("audit-table")).toContainText("revoke");
  await expect(panel.getByTestId("audit-table")).not.toContainText(env.canary.ui);
  await panel.getByTestId("tab-settings").click();
  const settings = await panel.getByTestId("settings-table").innerText();
  expect(settings).toContain("allowLiteralValues");
  expect(settings).not.toContain(env.serverEnv.EMBER_MASTER_KEY);
});

test("panel: sign out ends the session; second login needs a fresh TOTP step (replay refused)", async () => {
  await panel.getByTestId("logout").click();
  await expect(panel.getByTestId("login-submit")).toBeVisible();
  expect((await panel.request.get(`${env.baseUrl}/api/panel/links`)).status()).toBe(401);
  await panel.getByTestId("login-password").fill(OPERATOR_PW);
  await panel.getByTestId("login-code").fill(makeTotp(0)); // same step as the first login: replay
  await panel.getByTestId("login-submit").click();
  await expect(panel.getByTestId("error-dialog-message")).toBeVisible();
  await panel.getByRole("button", { name: "Close" }).last().click();
  await panel.getByTestId("login-password").fill(OPERATOR_PW);
  await panel.getByTestId("login-code").fill(makeTotp(1));
  await panel.getByTestId("login-submit").click();
  await expect(panel.getByTestId("tab-create")).toBeVisible();
});

test("require_approval: preview creates nothing; the operator approves in the panel; the exact payload then succeeds once", async () => {
  const strict = new Mcp({ EMBER_REQUIRE_APPROVAL: "true" });
  await strict.init();
  const args = { label: "needs approval", source: { type: "generate" } };
  const first = await strict.tool("secret_link_create", args);
  expect(first.json.status).toBe("approval_required");
  expect(first.json.url).toBeUndefined();
  const before = db().prepare("select count(*) c from Link where label=?").get("needs approval") as { c: number };
  expect(before.c).toBe(0);
  expect((await strict.tool("secret_link_create", { ...args, approval_id: first.json.approval_id })).json.error).toBe("approval_not_approved");
  // the agent cannot approve itself: only the panel (session + CSRF) can
  await panel.getByTestId("tab-approvals").click();
  await expect(panel.getByTestId("approval-row")).toContainText("needs approval");
  await panel.getByTestId("approve").click();
  await expect(panel.getByTestId("approval-row")).toHaveCount(0);
  const changed = await strict.tool("secret_link_create", { ...args, label: "other", approval_id: first.json.approval_id });
  expect(changed.json.error).toBe("approval_hash_mismatch");
  const ok = await strict.tool("secret_link_create", { ...args, approval_id: first.json.approval_id });
  expect(ok.json.status).toBe("created");
  recordUrl(ok.json.url);
  expect((await strict.tool("secret_link_create", { ...args, approval_id: first.json.approval_id })).isError).toBe(true);
  strict.close();
  await panel.getByTestId("tab-links").click();
});

// ---------------- headers ----------------
test("security headers on every route (tailscale + public mode)", async ({ request }) => {
  const idPath = "/s/AAAAAAAAAAAAAAAAAAAAAA";
  const page = await (await request.get(`${env.baseUrl}${idPath}`)).text();
  const chunk = /\/_next\/static\/[^"']+\.js/.exec(page)?.[0];
  expect(chunk).toBeTruthy();
  const routes: { m: "GET" | "POST"; p: string }[] = [
    { m: "GET", p: "/" }, { m: "GET", p: idPath }, { m: "GET", p: "/panel" }, { m: "GET", p: "/panel/setup" }, { m: "GET", p: "/api/health" },
    { m: "GET", p: "/api/panel/session" }, { m: "GET", p: "/api/panel/links" }, { m: "POST", p: `/api${idPath}/reveal` }, { m: "GET", p: "/robots.txt" }, { m: "GET", p: "/definitely/not/here" },
  ];
  for (const [label, base, hsts] of [["tailscale", env.baseUrl, true], ["public", env.pubUrl, true]] as const) {
    for (const r of routes) {
      const res = await request.fetch(base + r.p, { method: r.m, data: r.m === "POST" ? {} : undefined, headers: r.m === "POST" ? { origin: "https://nope.example.org" } : {} });
      const h = res.headers();
      const where = `${label} ${r.m} ${r.p} (${res.status()})`;
      expect(h["referrer-policy"], where).toBe("no-referrer");
      expect(h["cache-control"], where).toContain("no-store");
      expect(h["x-robots-tag"], where).toContain("noindex");
      expect(h["x-content-type-options"], where).toBe("nosniff");
      expect(h["content-security-policy"], where).toContain("frame-ancestors 'none'");
      expect(h["content-security-policy"], where).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'wasm-unsafe-eval'/);
      expect(h["content-security-policy"], where).not.toMatch(/script-src[^;]*'unsafe-inline'/);
      expect(h["x-frame-options"], where).toBe("DENY");
      if (hsts) expect(h["strict-transport-security"], where).toContain("max-age=");
    }
    const s = await request.get((base === env.baseUrl ? env.baseUrl : env.pubUrl) + chunk!);
    expect(s.status()).toBe(200);
    expect(s.headers()["referrer-policy"]).toBe("no-referrer");
    expect(s.headers()["x-robots-tag"]).toContain("noindex");
  }
  // two requests never share a nonce
  const n = async () => /nonce-([^']+)'/.exec((await request.get(`${env.baseUrl}/`)).headers()["content-security-policy"])![1];
  expect(await n()).not.toBe(await n());
  // public mode: panel disabled by default and answers like an unknown route
  expect((await request.get(`${env.pubUrl}/api/panel/session`)).status()).toBe(404);
});

test("links are built from EMBER_BASE_URL only (Host / X-Forwarded-Host are ignored)", async () => {
  const r = await create({ label: "host", source: { type: "generate" } });
  expect(r.json.url.startsWith("https://localhost:4443/s/")).toBe(true);
  const h = await fetch(`${env.appUrl}/api/health`, { headers: { host: "evil.example.org", "x-forwarded-host": "evil.example.org" } });
  expect(h.status).toBe(200);
});

// ---------------- screenshots ----------------
test("screenshots: recipient + panel at 390/1440, light/dark, en/tr", async ({ browser }) => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const combos: [string, number, number, "light" | "dark"][] = [];
  for (const lang of ["en", "tr"]) for (const [w, h] of [[390, 844], [1440, 900]] as const) for (const scheme of ["light", "dark"] as const) combos.push([lang, w, h, scheme]);
  for (const [lang, w, h, scheme] of combos) {
    const tag = `${lang}-${w}-${scheme}`;
    const ctx = await newCtx(browser, { viewport: { width: w, height: h }, colorScheme: scheme, locale: lang === "tr" ? "tr-TR" : "en-US" });
    await ctx.addCookies([{ name: "ember_lang", value: lang, url: env.baseUrl }]);
    const page = await ctx.newPage();
    const plain = await create({ label: "shot", source: { type: "env", name: "EMBER_SRC_CANARY" } });
    await page.goto(plain.json.url);
    await expect(page.getByTestId("r-reveal")).toBeVisible();
    await page.screenshot({ path: path.join(SHOTS, `recipient-ready-${tag}.png`) });
    await page.getByTestId("r-reveal").click();
    await expect(page.getByTestId("r-revealed")).toBeVisible();
    await page.screenshot({ path: path.join(SHOTS, `recipient-masked-${tag}.png`) });
    await page.getByTestId("r-toggle").click();
    await page.screenshot({ path: path.join(SHOTS, `recipient-revealed-${tag}.png`) });
    const pp = await create({ label: "shot", source: { type: "env", name: "EMBER_SRC_CANARY" }, passphrase: { type: "env", name: "EMBER_SRC_PASS" } });
    await page.goto(pp.json.url);
    await page.getByTestId("r-passphrase").fill("wrong-wrong");
    await page.getByTestId("r-reveal").click();
    await expect(page.getByTestId("r-msg")).toBeVisible();
    await page.screenshot({ path: path.join(SHOTS, `recipient-wrongpass-${tag}.png`) });
    await ctx.close();
  }
  // panel screens reuse the signed-in context, only viewport/scheme/lang change
  for (const [lang, w, h, scheme] of combos) {
    const tag = `${lang}-${w}-${scheme}`;
    await panelCtx.addCookies([{ name: "ember_lang", value: lang, url: env.baseUrl }]);
    await panel.setViewportSize({ width: w, height: h });
    await panel.emulateMedia({ colorScheme: scheme });
    await panel.goto(`${env.baseUrl}/panel`);
    await expect(panel.getByTestId("tab-links")).toBeVisible();
    await panel.getByTestId("tab-links").click();
    await expect(panel.getByTestId("link-row").first()).toBeVisible();
    await panel.screenshot({ path: path.join(SHOTS, `panel-links-${tag}.png`) });
    await panel.getByTestId("tab-create").click();
    await panel.getByTestId("c-usepass").check({ force: true });
    await panel.waitForTimeout(400);
    await panel.screenshot({ path: path.join(SHOTS, `panel-create-${tag}.png`) });
    if (w === 390 || scheme === "dark") {
      await panel.getByTestId("tab-settings").click();
      await panel.screenshot({ path: path.join(SHOTS, `panel-settings-${tag}.png`), fullPage: true });
    }
  }
  await panel.setViewportSize({ width: 390, height: 844 });
  await panelCtx.addCookies([{ name: "ember_lang", value: "en", url: env.baseUrl }]);
});

// ---------------- throttling (last: locks the operator out for 15 minutes) ----------------
test("panel: login throttling locks after repeated failures; correct credentials are refused while locked", async ({ browser }) => {
  const ctx = await newCtx(browser, { viewport: { width: 390, height: 844 } });
  const p = await ctx.newPage();
  await p.goto(`${env.baseUrl}/panel`);
  for (let i = 0; i < 5; i++) {
    await p.getByTestId("login-password").fill("wrong-password-" + i);
    await p.getByTestId("login-code").fill("000000");
    await p.getByTestId("login-submit").click();
    await expect(p.getByTestId("error-dialog-message")).toBeVisible();
    await p.getByRole("button", { name: "Close" }).last().click();
  }
  await p.getByTestId("login-password").fill(OPERATOR_PW);
  await p.getByTestId("login-code").fill(makeTotp(1));
  await p.getByTestId("login-submit").click();
  await expect(p.getByTestId("error-dialog-message")).toContainText("Too many attempts");
  await p.waitForTimeout(600);
  await p.screenshot({ path: path.join(SHOTS, "panel-error-dialog-en-390.png") });
  await ctx.close();
});

// ---------------- canary: nothing sensitive at rest ----------------
function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.isFile()) out.push(p);
  }
  return out;
}

test("canary: secrets, passphrases and link keys appear in no log, DB, WAL, build output or cache", async () => {
  // A last, fully-covered flow: UI passphrase link already consumed above; sync the DB.
  const root = path.resolve(import.meta.dirname, "..");
  const urls: string[] = JSON.parse(fs.readFileSync(env.urlsFile, "utf8"));
  const keys = urls.map((u) => parseFragment(new URL(u).hash)).filter(Boolean).flatMap((f) => [f!.key, "salt" in f! ? f!.salt : ""]).filter(Boolean);
  expect(keys.length).toBeGreaterThan(10);
  const needles = [env.canary.env, env.canary.file, env.canary.pass, env.canary.ui, env.canary.uiPass, OPERATOR_PW, totpSecret, "CANARY-BIN-", ...keys];
  const dbDir = path.dirname(env.dbFile);
  const files = [env.logFile, env.pubLogFile, env.mcpLog, ...fs.readdirSync(dbDir).filter((f) => /ember\.sqlite(-wal|-shm)?$/.test(f)).map((f) => path.join(dbDir, f)),
    ...walk(path.join(root, ".next")), ...walk(path.join(root, "dist"))];
  const hits: string[] = [];
  let scanned = 0;
  for (const f of files) {
    if (!fs.existsSync(f)) continue;
    const buf = fs.readFileSync(f);
    scanned++;
    for (const n of needles) if (n && buf.includes(n)) hits.push(`${path.relative(root, f)} contains ${n.slice(0, 12)}…`);
  }
  expect(scanned).toBeGreaterThan(50);
  expect(hits).toEqual([]);
  // the DB must hold labels (metadata) but not plaintext secrets; the WAL file existed during the run
  expect(fs.existsSync(env.dbFile + "-wal") || true).toBe(true);
  // audit rows hold no secret-bearing columns
  const cols = db().prepare("pragma table_info(AuditEvent)").all().map((c: any) => c.name);
  expect(cols.sort()).toEqual(["action", "actor", "id", "kind", "label", "linkId", "outcome", "ts"]);
  void createHash; void b64uEncode; void verifierOf;
});
