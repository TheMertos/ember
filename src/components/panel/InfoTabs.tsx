"use client";
import { Button, Card, Group, Stack, Table, Text, Code } from "@mantine/core";
import { IconCheck, IconX } from "@tabler/icons-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { useApp } from "../Providers";
import { fmt } from "./LinksTab";
import type { Settings } from "./PanelApp";

export function AuditTab() {
  const { t, run, lang } = useApp();
  const [ev, setEv] = useState<{ id: number; ts: number; actor: string; action: string; linkId: string | null; label: string | null; kind: string | null; outcome: string }[]>([]);
  useEffect(() => { void run(async () => setEv((await api<{ events: typeof ev }>("/api/panel/audit")).events)); }, [run]);
  return (
    <Table.ScrollContainer minWidth={560}>
      <Table striped verticalSpacing="xs" fz="sm" data-testid="audit-table">
        <Table.Thead><Table.Tr><Table.Th>{t("when")}</Table.Th><Table.Th>{t("actor")}</Table.Th><Table.Th>{t("action")}</Table.Th><Table.Th>{t("label")}</Table.Th><Table.Th>{t("outcome")}</Table.Th></Table.Tr></Table.Thead>
        <Table.Tbody>
          {ev.map((e) => (
            <Table.Tr key={e.id}><Table.Td className="nowrap-cell">{fmt(e.ts, lang)}</Table.Td><Table.Td>{e.actor}</Table.Td><Table.Td>{e.action}</Table.Td><Table.Td>{e.label ?? "–"}</Table.Td><Table.Td>{e.outcome}</Table.Td></Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

export function ApprovalsTab() {
  const { t, run } = useApp();
  const [items, setItems] = useState<{ id: string; summary: string }[]>([]);
  const load = useCallback(async () => { const r = await run(() => api<{ approvals: { id: string; summary: string }[] }>("/api/panel/approvals")); if (r) setItems(r.approvals); }, [run]);
  useEffect(() => { void load(); }, [load]);
  const decide = (id: string, approve: boolean) => void run(async () => { await api("/api/panel/approvals", { method: "POST", body: { id, approve } }); await load(); });
  return (
    <Stack gap="sm">
      {items.length === 0 && <Text c="dimmed">{t("noApprovals")}</Text>}
      {items.map((a) => (
        <Card withBorder key={a.id} padding="sm" data-testid="approval-row">
          <Text size="sm" style={{ overflowWrap: "anywhere" }}>{a.summary}</Text>
          <Group mt="xs"><Button size="compact-sm" leftSection={<IconCheck size={14} />} onClick={() => decide(a.id, true)} data-testid="approve">{t("approve")}</Button><Button size="compact-sm" variant="default" leftSection={<IconX size={14} />} onClick={() => decide(a.id, false)}>{t("deny")}</Button></Group>
        </Card>
      ))}
    </Stack>
  );
}

export function SettingsTab({ settings }: { settings: Settings }) {
  const { t } = useApp();
  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">{t("settingsNote")}</Text>
      <Table verticalSpacing="xs" fz="sm" data-testid="settings-table">
        <Table.Tbody>
          {Object.entries(settings).map(([k, v]) => (
            <Table.Tr key={k}><Table.Td><Code>{k}</Code></Table.Td><Table.Td style={{ overflowWrap: "anywhere" }}>{Array.isArray(v) ? v.join(", ") : String(v)}</Table.Td></Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Stack>
  );
}
