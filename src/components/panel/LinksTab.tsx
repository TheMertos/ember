"use client";
import { Badge, Button, Card, Group, Stack, Text } from "@mantine/core";
import { IconRefresh, IconTrash } from "@tabler/icons-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { Key } from "@/lib/i18n";
import { ConfirmModal, useApp } from "../Providers";

export type LinkItem = { id: string; label: string; kind: string; mode: number; state: string; createdBy: string; createdAt: number; expiresAt: number; viewedAt: number | null; attempts: number; maxAttempts: number };
export const fmt = (s: number | null, lang: string) => (s ? new Date(s * 1000).toLocaleString(lang, { dateStyle: "short", timeStyle: "short" }) : "–");
const color: Record<string, string> = { pending: "turquoise", viewed: "green", expired: "gray", revoked: "orange", burned: "red" };

export function LinksTab() {
  const { t, run, lang } = useApp();
  const [links, setLinks] = useState<LinkItem[] | null>(null);
  const [confirm, setConfirm] = useState<LinkItem | null>(null);
  const load = useCallback(async () => {
    const r = await run(() => api<{ links: LinkItem[] }>("/api/panel/links"));
    if (r) setLinks(r.links);
  }, [run]);
  useEffect(() => { void load(); }, [load]);
  return (
    <Stack gap="sm">
      <Group justify="flex-end"><Button variant="default" leftSection={<IconRefresh size={16} />} onClick={() => void load()} data-testid="refresh">{t("refresh")}</Button></Group>
      {links?.length === 0 && <Text c="dimmed" data-testid="no-links">{t("noLinks")}</Text>}
      {links?.map((l) => (
        <Card withBorder key={l.id} padding="sm" data-testid="link-row" data-state={l.state} data-label={l.label}>
          <Group justify="space-between" align="flex-start" wrap="nowrap" gap="xs">
            <Stack gap={2} style={{ minWidth: 0 }}>
              <Text fw={600} style={{ overflowWrap: "anywhere" }}>{l.label}</Text>
              <Text size="xs" c="dimmed">{l.kind} · {l.mode === 2 ? "🔑 " : ""}{t("created")} {fmt(l.createdAt, lang)} · {t("by")} {l.createdBy}</Text>
              <Text size="xs" c="dimmed">{t("expires")} {fmt(l.expiresAt, lang)}{l.viewedAt ? ` · ${t("viewedAt")} ${fmt(l.viewedAt, lang)}` : ""}</Text>
            </Stack>
            <Stack gap={6} align="flex-end" style={{ flexShrink: 0 }}>
              <Badge color={color[l.state] ?? "gray"} data-testid="state" styles={{ root: { overflow: "visible", maxWidth: "none", flexShrink: 0 }, label: { overflow: "visible", textOverflow: "clip" } }}>{t(`st_${l.state}` as Key)}</Badge>
              {l.state === "pending" && <Button size="compact-sm" color="red" variant="light" leftSection={<IconTrash size={14} />} onClick={() => setConfirm(l)} data-testid="revoke">{t("revoke")}</Button>}
            </Stack>
          </Group>
        </Card>
      ))}
      <ConfirmModal
        opened={confirm !== null}
        title={t("revokeTitle")}
        body={t("revokeBody")}
        confirmLabel={t("revoke")}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          const c = confirm;
          setConfirm(null);
          if (c) void run(async () => { await api(`/api/panel/links/${c.id}/revoke`, { method: "POST", body: {} }); await load(); });
        }}
      />
    </Stack>
  );
}
