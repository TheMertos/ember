"use client";
import { Alert, Button, Card, Group, Image, Stack, Text, TextInput, Title, Code } from "@mantine/core";
import { IconCheck, IconKey, IconLogin, IconArrowRight } from "@tabler/icons-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { api } from "@/lib/api";
import { useApp } from "../Providers";
import { SecretInput } from "../SecretInput";

export function LoginForm({ onDone }: { onDone: () => Promise<void> }) {
  const { t, run } = useApp();
  const pw = useRef<HTMLInputElement | null>(null);
  const code = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    const r = await run(() => api<{ csrf: string }>("/api/panel/login", { method: "POST", body: { password: pw.current?.value ?? "", code: (code.current?.value ?? "").trim() } }));
    if (pw.current) pw.current.value = "";
    if (code.current) code.current.value = "";
    setBusy(false);
    if (r) await onDone();
  }
  return (
    <Card withBorder padding="lg" maw={440} mx="auto">
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Stack gap="md">
          <Title order={4}>{t("loginTitle")}</Title>
          <input type="text" name="username" autoComplete="username" value="operator" readOnly hidden />
          <SecretInput inputRef={pw} label={t("password")} autoComplete="current-password" testId="login-password" />
          <TextInput ref={code} label={t("code")} inputMode="numeric" autoComplete="one-time-code" maxLength={6} data-testid="login-code" styles={{ input: { fontSize: 16 } }} />
          <Group><Button type="submit" leftSection={<IconLogin size={18} />} loading={busy} data-testid="login-submit">{t("signIn")}</Button></Group>
        </Stack>
      </form>
    </Card>
  );
}

export function SetupWizard() {
  const { t, run } = useApp();
  const router = useRouter();
  const tok = useRef<HTMLInputElement | null>(null);
  const pw = useRef<HTMLInputElement | null>(null);
  const code = useRef<HTMLInputElement | null>(null);
  const token = useRef("");
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [qr, setQr] = useState<{ qr: string; secret: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function first() {
    setBusy(true);
    token.current = (tok.current?.value ?? "").trim();
    const r = await run(() => api<{ qr: string; secret: string }>("/api/panel/setup", { method: "POST", body: { step: 1, token: token.current, password: pw.current?.value ?? "" } }));
    if (pw.current) pw.current.value = "";
    setBusy(false);
    if (r) { setQr(r); setStep(2); }
  }
  async function second() {
    setBusy(true);
    const r = await run(() => api("/api/panel/setup", { method: "POST", body: { step: 2, token: token.current, code: (code.current?.value ?? "").trim() } }));
    setBusy(false);
    if (r) { token.current = ""; setStep(3); }
  }
  return (
    <Card withBorder padding="lg" maw={480} mx="auto">
      <Stack gap="md">
        <Title order={4}>{t("setupTitle")}</Title>
        {step === 1 && (
          <form onSubmit={(e) => { e.preventDefault(); void first(); }}>
            <Stack gap="md">
              <Text size="sm">{t("setupIntro")}</Text>
              <SecretInput inputRef={tok} label={t("setupToken")} testId="setup-token" />
              <SecretInput inputRef={pw} label={t("newPassword")} autoComplete="new-password" testId="setup-password" />
              <Group><Button type="submit" leftSection={<IconArrowRight size={18} />} loading={busy} data-testid="setup-continue">{t("continue")}</Button></Group>
            </Stack>
          </form>
        )}
        {step === 2 && qr && (
          <form onSubmit={(e) => { e.preventDefault(); void second(); }}>
            <Stack gap="md">
              <Text size="sm">{t("setupScan")}</Text>
              <Image src={qr.qr} alt="QR" w={192} h={192} style={{ background: "#fff", borderRadius: 8 }} />
              <Text size="sm">{t("setupKey")}: <Code data-testid="setup-secret">{qr.secret}</Code></Text>
              <TextInput ref={code} label={t("code")} inputMode="numeric" autoComplete="one-time-code" maxLength={6} data-testid="setup-code" styles={{ input: { fontSize: 16 } }} />
              <Group><Button type="submit" leftSection={<IconKey size={18} />} loading={busy} data-testid="setup-finish">{t("finish")}</Button></Group>
            </Stack>
          </form>
        )}
        {step === 3 && (
          <Stack gap="md">
            <Alert color="green" icon={<IconCheck size={18} />} data-testid="setup-done">{t("setupDone")}</Alert>
            <Group><Button leftSection={<IconLogin size={18} />} onClick={() => router.push("/panel")}>{t("signIn")}</Button></Group>
          </Stack>
        )}
      </Stack>
    </Card>
  );
}
