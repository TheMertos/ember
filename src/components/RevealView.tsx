"use client";
import { Alert, Button, Card, Container, Group, Loader, Stack, Text, Title, Textarea } from "@mantine/core";
import { IconAlertCircle, IconCheck, IconCopy, IconDownload, IconEye, IconEyeOff, IconFlame, IconLockOpen } from "@tabler/icons-react";
import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { b64uDecode, b64uEncode } from "@/core/b64";
import { deriveKeys, open, type Record_ } from "@/core/envelope";
import { parseFragment, ID_RE, type Fragment } from "@/core/link";
import { useApp } from "./Providers";
import { LangSwitch, SchemeToggle } from "./Chrome";
import { SecretInput } from "./SecretInput";

type Phase = "init" | "invalid" | "ready" | "working" | "revealed" | "unavailable" | "burned" | "failed";

export function RevealView() {
  const { t } = useApp();
  const params = useParams<{ id: string }>();
  const id = params.id;
  const fragRef = useRef<Fragment | null>(null);
  const passRef = useRef<HTMLInputElement | null>(null);
  const secretRef = useRef<HTMLTextAreaElement | null>(null);
  const recRef = useRef<Record_ | null>(null);
  const [phase, setPhase] = useState<Phase>("init");
  const [msg, setMsg] = useState<string | null>(null);
  const [working, setWorking] = useState<"derive" | "send">("send");
  const [shown, setShown] = useState(false);
  const [mode, setMode] = useState<1 | 2 | null>(null);
  const [revealedKind, setRevealedKind] = useState<{ kind: "text" | "file"; name: string } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const f = parseFragment(window.location.hash);
    if (!f || !ID_RE.test(id)) {
      setPhase("invalid");
      return;
    }
    fragRef.current = f;
    setMode(f.mode);
    setPhase("ready");
  }, [id]);

  // Fill the revealed secret into the DOM node directly: it never enters React state.
  useEffect(() => {
    if (phase === "revealed" && recRef.current?.kind === "text" && secretRef.current) {
      secretRef.current.value = new TextDecoder().decode(recRef.current.data);
    }
  }, [phase]);

  async function reveal() {
    const f = fragRef.current;
    if (!f) return;
    setMsg(null);
    setPhase("working");
    try {
      let passphrase: string | undefined;
      if (f.mode === 2) {
        passphrase = passRef.current?.value ?? "";
        if (passphrase.length === 0) { setPhase("ready"); return; }
      }
      setWorking("derive");
      const keys = await deriveKeys({ id, mode: f.mode, key: f.key, salt: f.mode === 2 ? f.salt : undefined, passphrase });
      setWorking("send");
      const res = await fetch(`/api/s/${id}/reveal`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(keys.proof ? { proof: b64uEncode(keys.proof) } : {}),
        cache: "no-store",
        credentials: "omit",
        referrerPolicy: "no-referrer",
      });
      if (res.status === 403) {
        const j = (await res.json()) as { remaining?: number };
        if ((j.remaining ?? 0) <= 0) { setPhase("burned"); return; }
        setMsg(t("rWrong", { n: j.remaining ?? 0 }));
        if (passRef.current) passRef.current.value = "";
        setPhase("ready");
        return;
      }
      if (res.status === 429) { setMsg(t("rRate")); setPhase("ready"); return; }
      if (!res.ok) { setPhase("unavailable"); return; }
      const j = (await res.json()) as { data: string; expiresAt: number; mode: 1 | 2 };
      // the fragment key is no longer needed in the address bar
      history.replaceState(null, "", window.location.pathname);
      try {
        recRef.current = await open(keys, { id, mode: j.mode, expiresAt: j.expiresAt }, b64uDecode(j.data));
        fragRef.current = null;
        setRevealedKind({ kind: recRef.current.kind, name: recRef.current.name ?? "" });
        setPhase("revealed");
      } catch {
        setPhase("failed");
      }
    } catch {
      setMsg(t("rNetwork"));
      setPhase("ready");
    }
  }

  async function copy() {
    const v = secretRef.current?.value ?? "";
    try {
      await navigator.clipboard.writeText(v);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      secretRef.current?.select();
    }
  }

  function download() {
    const r = recRef.current;
    if (!r) return;
    const url = URL.createObjectURL(new Blob([r.data as BlobPart], { type: "application/octet-stream" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = r.name || "secret.bin";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  return (
    <Container size="xs" py="xl">
      <Stack gap="md">
        <Group justify="space-between" wrap="nowrap">
          <Group gap="xs" wrap="nowrap"><IconFlame size={26} color="var(--mantine-color-turquoise-6)" /><Title order={3}>{t("appName")}</Title></Group>
          <Group gap="xs" wrap="nowrap"><LangSwitch /><SchemeToggle /></Group>
        </Group>
        <Card withBorder padding="lg">
          <Stack gap="md">
            <Title order={4} data-testid="r-title">{t("rTitle")}</Title>
            {phase === "init" && <Loader size="sm" />}
            {phase === "invalid" && <Alert color="red" icon={<IconAlertCircle size={18} />} data-testid="r-invalid">{t("rInvalidLink")}</Alert>}
            {phase === "unavailable" && <Alert color="gray" icon={<IconAlertCircle size={18} />} data-testid="r-unavailable">{t("rUnavailable")}</Alert>}
            {phase === "burned" && <Alert color="red" icon={<IconAlertCircle size={18} />} data-testid="r-burned">{t("rBurned")}</Alert>}
            {phase === "failed" && <Alert color="red" icon={<IconAlertCircle size={18} />} data-testid="r-failed">{t("rDecryptFailed")}</Alert>}
            {(phase === "ready" || phase === "working") && (
              <>
                <Text size="sm">{t("rIntro")}</Text>
                {mode === 2 && <SecretInput inputRef={passRef} label={t("rPassphrase")} description={t("rPassphraseHint")} testId="r-passphrase" autoComplete="off" />}
                {msg && <Alert color="orange" icon={<IconAlertCircle size={18} />} data-testid="r-msg">{msg}</Alert>}
                <Group>
                  <Button leftSection={phase === "working" ? <Loader size={16} color="white" /> : <IconLockOpen size={18} />} onClick={reveal} disabled={phase === "working"} data-testid="r-reveal">
                    {phase === "working" && working === "derive" ? t("rDeriving") : t("rReveal")}
                  </Button>
                </Group>
              </>
            )}
            {phase === "revealed" && (
              <Stack gap="sm" data-testid="r-revealed">
                <Alert color="yellow" icon={<IconAlertCircle size={18} />}>{t("rRevealedNote")}</Alert>
                {revealedKind?.kind === "text" ? (
                  <>
                    <Textarea
                      ref={secretRef}
                      label={t("rSecret")}
                      readOnly
                      autosize
                      minRows={2}
                      maxRows={12}
                      classNames={{ input: `secret-box ${shown ? "" : "masked"}` }}
                      data-testid="r-secret"
                    />
                    <Group gap="xs">
                      <Button variant="default" leftSection={shown ? <IconEyeOff size={18} /> : <IconEye size={18} />} onClick={() => setShown((s) => !s)} data-testid="r-toggle">{shown ? t("hide") : t("show")}</Button>
                      <Button leftSection={copied ? <IconCheck size={18} /> : <IconCopy size={18} />} onClick={copy} data-testid="r-copy">{copied ? t("copied") : t("copy")}</Button>
                    </Group>
                  </>
                ) : (
                  <Stack gap="xs">
                    <Text size="sm" fw={500}>{t("rFile")}: <span data-testid="r-filename">{revealedKind?.name}</span></Text>
                    <Group><Button leftSection={<IconDownload size={18} />} onClick={download} data-testid="r-download">{t("rDownload")}</Button></Group>
                  </Stack>
                )}
              </Stack>
            )}
          </Stack>
        </Card>
      </Stack>
    </Container>
  );
}
