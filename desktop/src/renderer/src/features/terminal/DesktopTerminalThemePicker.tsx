import type React from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { TerminalLooksPanel } from "@matrix-os/ui/terminal-appearance";
import "@matrix-os/ui/terminal-appearance.css";
import { Check, Palette } from "@renderer/lib/hugeicons";

import { DESKTOP_Z_INDEX } from "../../design/layering";
import { useConnection } from "../../stores/connection";
import { useTerminalAppearance } from "../../stores/terminal-appearance";
import { useDesktopTerminalLooks } from "./desktop-account-appearance";
import {
  getTerminalThemePreset,
  TERMINAL_THEME_OPTIONS,
} from "../../lib/terminal/terminal-themes";
import type { TerminalThemeId } from "../../lib/terminal/terminal-settings-types";

function isTerminalThemeId(value: string): value is TerminalThemeId {
  return TERMINAL_THEME_OPTIONS.some((option) => option.id === value);
}

export function DesktopTerminalThemePicker() {
  const looks = useDesktopTerminalLooks();
  // studio_v2_terminals on: the account looks panel (spec 2772 B2–B5); off: the local picker below.
  if (looks) return <AccountTerminalLooksButton looks={looks} />;
  return <LocalTerminalThemePicker />;
}

/** The shared panel reads --matrix-* tokens; on Electron they map to the desktop design tokens. */
const LOOKS_TOKENS = {
  "--matrix-fg": "var(--text-primary)",
  "--matrix-muted-fg": "var(--text-secondary)",
  "--matrix-card": "var(--bg-raised)",
  "--matrix-popover": "var(--bg-surface)",
  "--matrix-popover-fg": "var(--text-primary)",
  "--matrix-border": "var(--border-subtle)",
  "--matrix-input": "var(--border-default)",
  "--matrix-secondary": "var(--bg-hover)",
  "--matrix-secondary-fg": "var(--text-primary)",
  "--matrix-muted": "var(--bg-sunken)",
  "--matrix-ring": "var(--accent)",
  "--matrix-accent": "var(--accent)",
  "--matrix-success": "var(--success)",
  "--matrix-warning": "var(--status-attention)",
  "--matrix-destructive": "var(--danger)",
} as React.CSSProperties;

function AccountTerminalLooksButton({ looks }: { looks: NonNullable<ReturnType<typeof useDesktopTerminalLooks>> }) {
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <button
          type="button"
          aria-label="Terminal theme"
          title="Terminal theme"
          onPointerDown={(event) => event.stopPropagation()}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border outline-none transition-colors hover:bg-[var(--bg-hover)] focus-visible:ring-2"
          style={{ background: "var(--bg-surface)", borderColor: "var(--border-subtle)", color: "var(--text-primary)" }}
        >
          <Palette size={14} aria-hidden="true" />
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0" style={{ background: "rgb(0 0 0 / 0.3)", zIndex: DESKTOP_Z_INDEX.dialog }} />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 max-h-[80vh] w-[min(720px,90vw)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border p-5"
          style={{ ...LOOKS_TOKENS, background: "var(--bg-surface)", borderColor: "var(--border-subtle)", color: "var(--text-primary)", zIndex: DESKTOP_Z_INDEX.dialog }}
        >
          <Dialog.Title className="mb-3 text-sm font-semibold">Terminal</Dialog.Title>
          <TerminalLooksPanel looks={looks} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function LocalTerminalThemePicker() {
  const api = useConnection((state) => state.api);
  const themeId = useTerminalAppearance((state) => state.themeId);
  const setThemeId = useTerminalAppearance((state) => state.setThemeId);

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label="Shell theme"
          title="Shell theme"
          disabled={!api}
          onPointerDown={(event) => event.stopPropagation()}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border outline-none transition-colors hover:bg-[var(--bg-hover)] focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-50"
          style={{
            background: "var(--bg-surface)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          <Palette size={14} aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          aria-label="Shell theme"
          side="bottom"
          align="end"
          sideOffset={6}
          className="max-h-[min(440px,calc(100vh-32px))] min-w-[270px] overflow-y-auto rounded-xl border p-2 shadow-xl"
          style={{
            zIndex: DESKTOP_Z_INDEX.popover,
            background: "var(--bg-overlay)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          <p className="px-2 pb-2 pt-1 text-[10px] font-semibold uppercase tracking-[0.12em]" style={{ color: "var(--text-tertiary)" }}>
            Shell colors
          </p>
          <DropdownMenu.RadioGroup
            value={themeId}
            onValueChange={(value) => {
              if (api && isTerminalThemeId(value)) setThemeId(value, api);
            }}
          >
            {TERMINAL_THEME_OPTIONS.map((option) => {
              const preset = getTerminalThemePreset(option.id);
              return (
                <DropdownMenu.RadioItem
                  key={option.id}
                  value={option.id}
                  disabled={!api}
                  className="flex cursor-default items-center gap-3 rounded-lg px-2 py-2 outline-none data-[highlighted]:bg-[var(--bg-hover)]"
                  style={{ background: option.id === themeId ? "var(--bg-selected)" : undefined }}
                >
                  <span
                    aria-hidden="true"
                    className="flex size-8 shrink-0 items-center gap-0.5 rounded-lg border px-1.5"
                    style={{ background: preset.background, borderColor: "var(--border-subtle)" }}
                  >
                    <span className="h-1.5 w-1.5 rounded-full" style={{ background: preset.green }} />
                    <span className="h-1.5 w-2.5 rounded-sm" style={{ background: preset.blue }} />
                    <span className="h-1.5 w-2 rounded-sm" style={{ background: preset.magenta }} />
                  </span>
                  <span className="min-w-0 flex-1 text-sm font-medium">{option.label}</span>
                  <span className="flex w-4 items-center justify-center">
                    <DropdownMenu.ItemIndicator>
                      <Check size={14} aria-hidden="true" />
                    </DropdownMenu.ItemIndicator>
                  </span>
                </DropdownMenu.RadioItem>
              );
            })}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
