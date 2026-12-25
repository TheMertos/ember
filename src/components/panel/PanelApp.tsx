"use client";
import { Box, Container, Group, Loader, Stack, Tabs, Title, ActionIcon } from "@mantine/core";
import { IconChecklist, IconFlame, IconHistory, IconLink, IconLogout, IconPlus, IconSettings } from "@tabler/icons-react";
import { useCallback, useEffect, useState } from "react";
import { api, setCsrf } from "@/lib/api";
import { useApp } from "../Providers";
import { LangSwitch, SchemeToggle } from "../Chrome";
import { LoginForm, SetupWizard } from "./Auth";
import { LinksTab } from "./LinksTab";
import { CreateTab } from "./CreateTab";
import { AuditTab, ApprovalsTab, SettingsTab } from "./InfoTabs";

type Sess = { state: "none" | "pending" | "active"; authenticated: boolean; csrf: string | null };
export type Settings = { baseUrl: string; maxSecretBytes: number; defaultTtlSeconds: number; maxTtlSeconds: number; maxAttempts: number; requireApproval: boolean; [k: string]: unknown };

export function PanelApp({ initial }: { initial: "login" | "setup" }) {
  const { t, run } = useApp();
  const [sess, setSess] = useState<Sess | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [tab, setTab] = useState<string>("links");
  const [off, setOff] = useState(false);

  const load = useCallback(async () => {
    try {
      const s = await api<Sess>("/api/panel/session");
      if (s.csrf) setCsrf(s.csrf);
      setSess(s);
      if (s.authenticated) setSettings((await api<{ config: Settings }>("/api/panel/settings")).config);
    } catch {
      setOff(true);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const header = (
    <Group justify="space-between" wrap="nowrap" mb="md">
      <Group gap="xs" wrap="nowrap"><IconFlame size={26} color="var(--mantine-color-turquoise-6)" /><Title order={3}>{t("appName")}</Title></Group>
      <Group gap="xs" wrap="nowrap">
        <LangSwitch />
        <SchemeToggle />
        {sess?.authenticated && (
          <ActionIcon variant="default" size={36} aria-label={t("signOut")} data-testid="logout" onClick={() => void run(async () => { await api("/api/panel/logout", { method: "POST", body: {} }); setSess(null); setSettings(null); await load(); })}>
            <IconLogout size={18} />
          </ActionIcon>
        )}
      </Group>
    </Group>
  );

  return (
    <Container size="md" py="md">
      {header}
      {off && <Title order={4}>404</Title>}
      {!off && !sess && <Loader size="sm" />}
      {sess && !sess.authenticated && (
        sess.state === "active" && initial !== "setup" ? <LoginForm onDone={load} /> : sess.state === "active" ? <LoginForm onDone={load} /> : <SetupWizard />
      )}
      {sess?.authenticated && settings && (
        <Tabs value={tab} onChange={(v) => setTab(v ?? "links")} keepMounted={false}>
          <Tabs.List style={{ flexWrap: "nowrap" }}>
            <Tabs.Tab value="links" aria-label={t("tabLinks")} leftSection={<IconLink size={18} />} data-testid="tab-links"><Box visibleFrom="sm">{t("tabLinks")}</Box></Tabs.Tab>
            <Tabs.Tab value="create" aria-label={t("tabCreate")} leftSection={<IconPlus size={18} />} data-testid="tab-create"><Box visibleFrom="sm">{t("tabCreate")}</Box></Tabs.Tab>
            <Tabs.Tab value="approvals" aria-label={t("tabApprovals")} leftSection={<IconChecklist size={18} />} data-testid="tab-approvals"><Box visibleFrom="sm">{t("tabApprovals")}</Box></Tabs.Tab>
            <Tabs.Tab value="audit" aria-label={t("tabAudit")} leftSection={<IconHistory size={18} />} data-testid="tab-audit"><Box visibleFrom="sm">{t("tabAudit")}</Box></Tabs.Tab>
            <Tabs.Tab value="settings" aria-label={t("tabSettings")} leftSection={<IconSettings size={18} />} data-testid="tab-settings"><Box visibleFrom="sm">{t("tabSettings")}</Box></Tabs.Tab>
          </Tabs.List>
          <Stack mt="md">
            <Tabs.Panel value="links"><LinksTab /></Tabs.Panel>
            <Tabs.Panel value="create"><CreateTab settings={settings} onCreated={() => undefined} /></Tabs.Panel>
            <Tabs.Panel value="approvals"><ApprovalsTab /></Tabs.Panel>
            <Tabs.Panel value="audit"><AuditTab /></Tabs.Panel>
            <Tabs.Panel value="settings"><SettingsTab settings={settings} /></Tabs.Panel>
          </Stack>
        </Tabs>
      )}
    </Container>
  );
}
