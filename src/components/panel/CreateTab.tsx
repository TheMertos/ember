"use client";
import { ActionIcon, Alert, Button, Card, Group, NativeSelect, NumberInput, SegmentedControl, Stack, Switch, Text, TextInput, Textarea } from "@mantine/core";
import { IconCheck, IconCopy, IconDice5, IconFile, IconLock, IconPlus } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { b64uEncode } from "@/core/b64";
import { deriveKeys, seal, verifierOf, type Record_ } from "@/core/envelope";
import { buildFragment, buildUrl, newId, newKey, newSalt } from "@/core/link";
import { useApp } from "../Providers";
import { SecretInput } from "../SecretInput";
import type { Settings } from "./PanelApp";

function randomAlnum(n: number): string {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  const buf = new Uint8Array(1);
  while (out.length < n) {
    crypto.getRandomValues(buf);
    if (buf[0] < 248) out += A[buf[0] % 62]; // 248 = 62*4: rejection sampling, no modulo bias
  }
  return out;
}

export function CreateTab({ settings }: { settings: Settings; onCreated: () => void }) {
  const { t, run } = useApp();
  const labelRef = useRef<HTMLInputElement | null>(null);
  const secretRef = useRef<HTMLTextAreaElement | null>(null);
  const passRef = useRef<HTMLInputElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const resultPass = useRef<HTMLInputElement | null>(null);
  const [kind, setKind] = useState<"text" | "file">("text");
  const [fileName, setFileName] = useState<string | null>(null);
  const [ttl, setTtl] = useState("86400");
  const [usePass, setUsePass] = useState(false);
  const [attempts, setAttempts] = useState<number | string>(settings.maxAttempts);
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [hadPass, setHadPass] = useState(false);
  const [copied, setCopied] = useState(false);
  const [bad, setBad] = useState<string | null>(null);

  useEffect(() => {
    if (url && hadPass && resultPass.current) resultPass.current.value = lastPass.current;
  }, [url, hadPass]);
  const lastPass = useRef("");

  async function create() {
    setBad(null);
    const label = (labelRef.current?.value ?? "").trim();
    if (!label) { setBad(t("e_invalid_params")); return; }
    let rec: Record_;
    if (kind === "text") {
      const v = secretRef.current?.value ?? "";
      if (!v) { setBad(t("e_invalid_params")); return; }
      rec = { kind: "text", data: new TextEncoder().encode(v) };
    } else {
      const f = fileRef.current?.files?.[0];
      if (!f) { setBad(t("e_invalid_params")); return; }
      rec = { kind: "file", name: f.name.slice(0, 200), mime: (f.type || "application/octet-stream").slice(0, 100), data: new Uint8Array(await f.arrayBuffer()) };
    }
    if (rec.data.length > settings.maxSecretBytes) { setBad(t("e_tooLarge")); return; }
    const pass = usePass ? passRef.current?.value ?? "" : "";
    if (usePass && pass.length < 8) { setBad(t("e_invalid_params")); return; }
    setBusy(true);
    const r = await run(async () => {
      const id = newId(), key = newKey();
      const mode = usePass ? 2 : 1;
      const salt = usePass ? newSalt() : undefined;
      const keys = await deriveKeys({ id, mode, key, salt, passphrase: usePass ? pass : undefined });
      const expiresAt = Math.floor(Date.now() / 1000) + Number(ttl);
      const data = await seal(keys, { id, mode, expiresAt }, rec);
      try {
        await api("/api/panel/links", { method: "POST", body: { id, label, kind: rec.kind, mode, expiresAt, maxAttempts: Number(attempts) || settings.maxAttempts, verifier: keys.proof ? await verifierOf(keys.proof) : null, data: b64uEncode(data), sizeBucket: data.length } });
      } catch (e) {
        if (e instanceof ApiError) throw e;
        throw new ApiError("network", 0);
      }
      return buildUrl(settings.baseUrl, id, buildFragment(mode, key, salt));
    });
    setBusy(false);
    if (r) {
      lastPass.current = pass;
      setHadPass(usePass);
      setUrl(r);
      if (secretRef.current) secretRef.current.value = "";
      if (passRef.current) passRef.current.value = "";
      if (fileRef.current) fileRef.current.value = "";
      setFileName(null);
    }
  }

  async function copy(v: string) {
    try { await navigator.clipboard.writeText(v); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard may be unavailable */ }
  }

  if (url) {
    return (
      <Card withBorder padding="lg" data-testid="created">
        <Stack gap="md">
          <Alert color="green" icon={<IconCheck size={18} />} title={t("linkReady")}>{t("linkNote")}</Alert>
          <Text className="link-box" data-testid="created-url">{url}</Text>
          <Group><Button leftSection={copied ? <IconCheck size={18} /> : <IconCopy size={18} />} onClick={() => void copy(url)} data-testid="copy-link">{copied ? t("copied") : t("copy")}</Button></Group>
          {hadPass && <TextInput ref={resultPass} label={t("rPassphrase")} readOnly data-testid="created-pass" styles={{ input: { fontSize: 16, fontFamily: "var(--mantine-font-family-monospace)" } }} />}
          <Group><Button variant="default" leftSection={<IconPlus size={18} />} onClick={() => { lastPass.current = ""; setUrl(null); setUsePass(false); }} data-testid="create-another">{t("newLink")}</Button></Group>
        </Stack>
      </Card>
    );
  }

  return (
    <Card withBorder padding="lg">
      <form onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <Stack gap="md">
          <TextInput ref={labelRef} label={t("label")} description={t("labelHint")} maxLength={80} data-testid="c-label" styles={{ input: { fontSize: 16 } }} />
          <SegmentedControl value={kind} onChange={(v) => setKind(v as "text" | "file")} data={[{ value: "text", label: t("kindText") }, { value: "file", label: t("kindFile") }]} aria-label={t("kind")} data-testid="c-kind" />
          {kind === "text" ? (
            <Textarea ref={secretRef} label={t("secret")} autosize minRows={3} maxRows={10} autoComplete="off" spellCheck={false} data-testid="c-secret" styles={{ input: { fontSize: 16, fontFamily: "var(--mantine-font-family-monospace)" } }} />
          ) : (
            <Stack gap={4}>
              <Text size="sm" fw={500}>{t("kindFile")}</Text>
              <Group gap="sm" wrap="nowrap">
                <Button variant="default" leftSection={<IconFile size={18} />} onClick={() => fileRef.current?.click()} data-testid="c-file-btn">{t("chooseFile")}</Button>
                <Text size="sm" c="dimmed" style={{ overflowWrap: "anywhere" }}>{fileName ?? t("noFile")}</Text>
              </Group>
              <input ref={fileRef} type="file" className="hidden-file-input" data-testid="c-file" tabIndex={-1} onChange={(e) => setFileName(e.target.files?.[0]?.name ?? null)} />
            </Stack>
          )}
          <NativeSelect label={t("ttl")} value={ttl} onChange={(e) => setTtl(e.currentTarget.value)} data={[{ value: "3600", label: t("ttl1h") }, { value: "86400", label: t("ttl24h") }, { value: "604800", label: t("ttl7d") }].filter((o) => Number(o.value) <= settings.maxTtlSeconds)} data-testid="c-ttl" styles={{ input: { fontSize: 16 } }} />
          <Switch checked={usePass} onChange={(e) => setUsePass(e.currentTarget.checked)} label={t("usePassphrase")} thumbIcon={usePass ? <IconLock size={12} /> : undefined} data-testid="c-usepass" />
          {usePass && (
            <>
              <SecretInput
                inputRef={passRef}
                label={t("rPassphrase")}
                testId="c-pass"
                extra={<ActionIcon variant="subtle" color="gray" w={32} h={32} aria-label={t("generate")} onClick={() => { if (passRef.current) { passRef.current.value = randomAlnum(20); passRef.current.type = "text"; } }} data-testid="c-gen"><IconDice5 size={18} /></ActionIcon>}
              />
              <NumberInput label={t("maxAttempts")} value={attempts} onChange={setAttempts} min={1} max={10} allowDecimal={false} styles={{ input: { fontSize: 16 } }} />
            </>
          )}
          {bad && <Alert color="red" data-testid="c-bad">{bad}</Alert>}
          <Group><Button type="submit" leftSection={<IconLock size={18} />} loading={busy} data-testid="c-submit">{busy ? t("creating") : t("createLink")}</Button></Group>
        </Stack>
      </form>
    </Card>
  );
}
