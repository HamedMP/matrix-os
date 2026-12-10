// Settings → Workspace → Terminal (spec 2772 B2; Figma 19.1–19.3). Registered by
// WS-1 into WS-15's Settings registry (spec 2792 LC-11) from WS-3's startup host
// (D12): the host passes `register`, so this module does not import the registry.
import type { ComponentType, ReactElement } from "react";
import type { AppColorMode } from "@matrix-os/terminal-themes";
import { EngineStatusRow } from "../terminal-engine/EngineStatusRow";
import type { AppearanceRequest } from "./appearance-client";
import { TerminalLooksPanel } from "./TerminalLooksPanel";
import { useTerminalLooks } from "./use-terminal-looks";

/** Structurally WS-15's `SettingsPage` (packages/ui/src/settings/registry.ts). */
export interface TerminalSettingsPageEntry {
  id: string;
  group: "workspace";
  label: string;
  icon: ComponentType<{ className?: string }>;
  load: () => Promise<ComponentType<{ context: Readonly<Record<string, unknown>> }>>;
  flag: string;
  order: number;
  keywords: readonly string[];
}

export interface TerminalSettingsOptions {
  /** The primary computer's transport (spec: the appearance doc's single writer). */
  request: AppearanceRequest;
  mode(): AppColorMode;
  /** Electron passes the apps it found on this computer; Web leaves it out (file import only). */
  fonts?: readonly string[];
}

function TerminalIcon({ className }: { className?: string }): ReactElement {
  return (
    <svg className={className} width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="1.5" y="2.5" width="13" height="11" rx="2" stroke="currentColor" />
      <path d="M4.5 6l2 2-2 2M8 10h3.5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function TerminalSettingsPage(props: TerminalSettingsOptions): ReactElement {
  const looks = useTerminalLooks(props.request, props.mode());
  return (
    <div className="matrix-terminal-settings-page">
      <EngineStatusRow request={props.request} />
      {looks.state.status === "unavailable" ? (
        <div role="status" className="matrix-terminal-settings-row">Terminal settings are unavailable on this computer right now.</div>
      ) : (
        <TerminalLooksPanel looks={looks} {...(props.fonts ? { fonts: props.fonts } : {})} />
      )}
    </div>
  );
}

export function terminalSettingsPage(options: TerminalSettingsOptions): TerminalSettingsPageEntry {
  return {
    id: "terminal",
    group: "workspace",
    label: "Terminal",
    icon: TerminalIcon,
    load: async () => function TerminalSettingsRoute() { return <TerminalSettingsPage {...options} />; },
    flag: "studio_v2_terminals",
    order: 30,
    keywords: ["theme", "font", "cursor", "palette", "colors", "import", "ghostty", "iterm", "base16", "engine", "herdr", "scrollback"],
  };
}

/** Call from the Studio startup host with WS-15's `registerSettingsPage`. Returns the unregister function. */
export function registerTerminalSettings(register: (page: TerminalSettingsPageEntry) => () => void, options: TerminalSettingsOptions): () => void {
  return register(terminalSettingsPage(options));
}
