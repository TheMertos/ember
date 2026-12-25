"use client";
import { Anchor, Container, Stack, Text, Title, Group } from "@mantine/core";
import { IconFlame } from "@tabler/icons-react";
import { useApp } from "./Providers";
import { LangSwitch } from "./Chrome";

export function Landing() {
  const { t } = useApp();
  return (
    <Container size="xs" py="xl">
      <Stack gap="md">
        <Group justify="space-between"><Group gap="xs"><IconFlame size={28} color="var(--mantine-color-turquoise-6)" /><Title order={2}>{t("appName")}</Title></Group><LangSwitch /></Group>
        <Text c="dimmed">{t("tagline")}</Text>
        <Text>{t("landingBody")}</Text>
        <Anchor href="/panel" size="sm">{t("openPanel")}</Anchor>
      </Stack>
    </Container>
  );
}
