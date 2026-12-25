"use client";
import { ColorSchemeScript, MantineProvider, createTheme, Modal, Text, Button, Group, type MantineColorsTuple } from "@mantine/core";
import { IconAlertTriangle, IconX, IconCheck } from "@tabler/icons-react";
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { DICTS, errorKey, type Key, type Lang } from "@/lib/i18n";
import { ApiError } from "@/lib/api";

const turquoise: MantineColorsTuple = ["#e6fffa", "#c5f7ee", "#94eddc", "#5fe2c9", "#36d8b9", "#1ccdaa", "#12b595", "#0c9a80", "#087f6a", "#046556"];
const theme = createTheme({
  primaryColor: "turquoise",
  primaryShade: { light: 8, dark: 6 },
  colors: { turquoise },
  defaultRadius: "md",
  fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif',
  fontFamilyMonospace: 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
});

type Ctx = { lang: Lang; setLang: (l: Lang) => void; t: (k: Key, v?: Record<string, string | number>) => string; run: <T>(fn: () => Promise<T>) => Promise<T | undefined> };
const C = createContext<Ctx | null>(null);
export const useApp = () => {
  const c = useContext(C);
  if (!c) throw new Error("no provider");
  return c;
};

export function Providers({ children, nonce, initialLang }: { children: ReactNode; nonce: string; initialLang: Lang }) {
  const [lang, setLangState] = useState<Lang>(initialLang);
  const [err, setErr] = useState<string | null>(null);
  const t = useCallback((k: Key, v?: Record<string, string | number>) => {
    let s: string = DICTS[lang][k] ?? DICTS.en[k];
    if (v) for (const [a, b] of Object.entries(v)) s = s.replace(`{${a}}`, String(b));
    return s;
  }, [lang]);
  const setLang = useCallback((l: Lang) => {
    document.cookie = `ember_lang=${l}; Path=/; Max-Age=31536000; SameSite=Lax`;
    document.documentElement.lang = l;
    setLangState(l);
  }, []);
  // Shared error-dialog pattern: every failing action funnels through run().
  const run = useCallback(async <T,>(fn: () => Promise<T>) => {
    try {
      return await fn();
    } catch (e) {
      const code = e instanceof ApiError ? e.code : "unknown";
      setErr(t(errorKey(code)));
      return undefined;
    }
  }, [t]);
  const value = useMemo(() => ({ lang, setLang, t, run }), [lang, setLang, t, run]);
  return (
    <MantineProvider theme={theme} defaultColorScheme="auto" getStyleNonce={() => nonce}>
      <C.Provider value={value}>
        {children}
        <Modal opened={err !== null} onClose={() => setErr(null)} title={<Group gap="xs" wrap="nowrap"><IconAlertTriangle size={20} color="var(--mantine-color-red-6)" /><Text fw={600}>{t("errorTitle")}</Text></Group>} centered>
          <Text role="alert" data-testid="error-dialog-message">{err}</Text>
          <Group justify="flex-end" mt="lg"><Button leftSection={<IconX size={16} />} onClick={() => setErr(null)}>{t("close")}</Button></Group>
        </Modal>
      </C.Provider>
    </MantineProvider>
  );
}

export function Scheme({ nonce }: { nonce: string }) {
  return <ColorSchemeScript nonce={nonce} defaultColorScheme="auto" />;
}

export function ConfirmModal({ opened, title, body, confirmLabel, onConfirm, onClose }: { opened: boolean; title: string; body: string; confirmLabel: string; onConfirm: () => void; onClose: () => void }) {
  const { t } = useApp();
  return (
    <Modal opened={opened} onClose={onClose} title={<Text fw={600}>{title}</Text>} centered>
      <Text>{body}</Text>
      <Group justify="flex-end" mt="lg">
        <Button variant="default" leftSection={<IconX size={16} />} onClick={onClose}>{t("cancel")}</Button>
        <Button color="red" leftSection={<IconCheck size={16} />} onClick={onConfirm} data-testid="confirm-yes">{confirmLabel}</Button>
      </Group>
    </Modal>
  );
}
