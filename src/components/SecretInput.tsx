"use client";
import { ActionIcon, TextInput } from "@mantine/core";
import { IconEye, IconEyeOff } from "@tabler/icons-react";
import { useState, type RefObject } from "react";
import { useApp } from "./Providers";

/** Uncontrolled secret field: the value lives only in the DOM node (read through the ref), never in React state.
 *  Fixed-width icon toggle: the field's right edge does not move between states. */
export function SecretInput({ inputRef, label, description, autoComplete = "off", testId, extra }: { inputRef: RefObject<HTMLInputElement | null>; label: string; description?: string; autoComplete?: string; testId?: string; extra?: React.ReactNode }) {
  const { t } = useApp();
  const [visible, setVisible] = useState(false);
  return (
    <TextInput
      ref={inputRef}
      label={label}
      description={description}
      type={visible ? "text" : "password"}
      autoComplete={autoComplete}
      autoCapitalize="off"
      spellCheck={false}
      data-testid={testId}
      styles={{ input: { fontSize: 16 } }}
      rightSectionWidth={extra ? 72 : 40}
      rightSection={
        <>
          {extra}
          <ActionIcon variant="subtle" color="gray" w={32} h={32} aria-label={visible ? t("hide") : t("show")} aria-pressed={visible} onClick={() => setVisible((v) => !v)}>
            {visible ? <IconEyeOff size={18} /> : <IconEye size={18} />}
          </ActionIcon>
        </>
      }
    />
  );
}
