import { useSyncExternalStore } from "react";
import { z } from "zod";

export const fontStacks = {
  nerd: "'MesloLGS NF', 'MesloLGM Nerd Font', 'JetBrainsMono Nerd Font', 'Hack Nerd Font', 'FiraCode Nerd Font', 'Symbols Nerd Font Mono', 'Geist Mono Variable', ui-monospace, monospace",
  system: "ui-monospace, 'SF Mono', Menlo, Consolas, 'DejaVu Sans Mono', monospace",
  geist: "'Geist Mono Variable', ui-monospace, monospace",
  jetbrains: "'JetBrains Mono', 'JetBrainsMono Nerd Font', ui-monospace, monospace",
  menlo: "Menlo, Monaco, 'DejaVu Sans Mono', monospace",
} as const;

export type FontId = keyof typeof fontStacks;

export const fontOptions: readonly { readonly value: FontId; readonly label: string }[] = [
  { value: "nerd", label: "Default (Nerd Font icons)" },
  { value: "system", label: "System monospace" },
  { value: "geist", label: "Geist Mono" },
  { value: "jetbrains", label: "JetBrains Mono" },
  { value: "menlo", label: "Menlo" },
];

export const fontSizeLimits = { min: 10, max: 24, initial: 14 } as const;

const Font = z.strictObject({
  family: z.enum(["nerd", "system", "geist", "jetbrains", "menlo"]),
  size: z.int().min(fontSizeLimits.min).max(fontSizeLimits.max),
});
export type TerminalFont = z.infer<typeof Font>;

const storageKey = "mos.terminal-font";
const fallback: TerminalFont = { family: "nerd", size: fontSizeLimits.initial };
const listeners = new Set<() => void>();

const read = (): TerminalFont => {
  try {
    const parsed = Font.safeParse(JSON.parse(window.localStorage.getItem(storageKey) ?? "null"));
    return parsed.success ? parsed.data : fallback;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return fallback;
  }
};

let font = read();

export const setTerminalFont = (next: Partial<TerminalFont>) => {
  const parsed = Font.safeParse({ ...font, ...next });
  if (!parsed.success) return;
  font = parsed.data;
  window.localStorage.setItem(storageKey, JSON.stringify(font));
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const terminalFont = () => font;

export const useTerminalFont = () => useSyncExternalStore(subscribe, () => font);
