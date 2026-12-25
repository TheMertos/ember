"use client";
import { ActionIcon, SegmentedControl, useComputedColorScheme, useMantineColorScheme } from "@mantine/core";
import { IconMoon, IconSun } from "@tabler/icons-react";
import { LANGS } from "@/lib/i18n";
import { useApp } from "./Providers";

export function LangSwitch() {
  const { lang, setLang, t } = useApp();
  return (
    <SegmentedControl size="xs" aria-label={t("language")} value={lang} onChange={(v) => setLang(v as typeof lang)} data={LANGS.map((l) => ({ value: l, label: l.toUpperCase() }))} />
  );
}

export function SchemeToggle() {
  const { setColorScheme } = useMantineColorScheme();
  const computed = useComputedColorScheme("light", { getInitialValueInEffect: true });
  const { t } = useApp();
  return (
    <ActionIcon variant="default" size={36} aria-label={t("theme")} onClick={() => setColorScheme(computed === "dark" ? "light" : "dark")}>
      <IconSun size={18} style={{ display: computed === "dark" ? "block" : "none" }} />
      <IconMoon size={18} style={{ display: computed === "dark" ? "none" : "block" }} />
    </ActionIcon>
  );
}
