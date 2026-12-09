import { useState, type ReactNode } from "react";
import { SettingsCard, SettingsRow } from "../SettingsRow.js";

export type DesktopUpdateState = "up-to-date" | "checking" | "downloading" | "ready" | "unknown";

export interface SystemDesktopVersion {
  version: string;
  state: DesktopUpdateState;
  /** The version being downloaded or ready to install. */
  availableVersion?: string | null;
}

export interface SystemComputerVersion {
  name: string;
  version: string | null;
  /** A newer release on this computer's channel; null when current. */
  availableVersion: string | null;
  /** Updates come from the owner's own operator path, not this page. */
  managedByOwner: boolean;
}

export interface SystemVersionRow {
  id: "desktop" | "computer";
  label: string;
  detail: string;
  badge: string | null;
  action: "restart-desktop" | "update-computer" | null;
}

const CHANNEL_LABELS: Readonly<Record<string, string>> = { dev: "Dev", canary: "Canary", beta: "Beta", stable: "Stable" };

function desktopDetail(desktop: SystemDesktopVersion): string {
  const next = desktop.availableVersion ?? null;
  switch (desktop.state) {
    case "up-to-date": return `${desktop.version} · up to date`;
    case "checking": return `${desktop.version} · checking for updates`;
    case "downloading": return next ? `${desktop.version} → ${next} downloading` : `${desktop.version} · downloading an update`;
    case "ready": return next ? `${desktop.version} → ${next} ready` : `${desktop.version} · update ready`;
    default: return desktop.version;
  }
}

/** The Versions rows (spec 2792 LC-26): pure, so Web and Electron show the same words. */
export function systemVersionRows(desktop: SystemDesktopVersion | null, computer: SystemComputerVersion): SystemVersionRow[] {
  const rows: SystemVersionRow[] = [];
  if (desktop) {
    rows.push({
      id: "desktop",
      label: "Desktop app",
      detail: desktopDetail(desktop),
      badge: desktop.state === "up-to-date" ? "Latest" : null,
      action: desktop.state === "ready" ? "restart-desktop" : null,
    });
  }
  const current = computer.version ?? "Version unknown";
  const available = computer.availableVersion && computer.availableVersion !== computer.version ? computer.availableVersion : null;
  rows.push({
    id: "computer",
    label: computer.name,
    detail: available ? `${current} → ${available} available` : computer.version ? `${current} · up to date` : current,
    badge: !available && computer.version ? "Latest" : null,
    action: available && !computer.managedByOwner ? "update-computer" : null,
  });
  return rows;
}

function ConfirmAction({ label, confirmLabel, warning, onConfirm }: {
  label: string;
  confirmLabel: string;
  warning: string;
  onConfirm(): Promise<void>;
}) {
  const [phase, setPhase] = useState<"idle" | "asking" | "busy" | "failed">("idle");
  if (phase === "idle" || phase === "failed") {
    return (
      <span className="mx-system__action">
        {phase === "failed" ? <span role="alert" className="mx-settings-row__description">Could not restart. Try again.</span> : null}
        <button type="button" className="mx-button" onClick={() => setPhase("asking")}>{label}</button>
      </span>
    );
  }
  return (
    <span className="mx-system__confirm" role="group" aria-label={label}>
      <span className="mx-settings-row__description">{warning}</span>
      <button type="button" className="mx-button mx-button--quiet" disabled={phase === "busy"} onClick={() => setPhase("idle")}>Cancel</button>
      <button
        type="button"
        className="mx-button mx-button--primary"
        disabled={phase === "busy"}
        onClick={() => {
          setPhase("busy");
          void onConfirm().then(() => setPhase("idle"), (error: unknown) => {
            console.warn("[settings] restart failed", error instanceof Error ? error.name : typeof error);
            setPhase("failed");
          });
        }}
      >
        {confirmLabel}
      </button>
    </span>
  );
}

/**
 * Settings · System (spec 2792 LC-26, Figma 3g.18 3050:16681): the desktop
 * app and computer versions side by side, the update channel, diagnostics,
 * and the rare heavy actions behind a confirmation. Each surface passes only
 * the actions it supports; a row without an action is not shown. The
 * surface's full system details stay one click away in `details`.
 */
export function SystemPage({ desktop, computer, channel, onUpdateComputer, onRestartDesktop, onExport, onRestart, details }: {
  /** Electron's own version; null on Web. */
  desktop: SystemDesktopVersion | null;
  computer: SystemComputerVersion;
  /** `updateChannel` from `/api/system/info`; null when unknown. */
  channel: string | null;
  onUpdateComputer?: () => Promise<void>;
  onRestartDesktop?: () => void;
  onExport?: () => void;
  onRestart?: () => Promise<void>;
  details?: ReactNode;
}) {
  const [updating, setUpdating] = useState<"idle" | "busy" | "started" | "failed">("idle");
  const rows = systemVersionRows(desktop, computer);
  const startUpdate = () => {
    if (!onUpdateComputer || updating === "busy" || updating === "started") return;
    setUpdating("busy");
    void onUpdateComputer().then(() => setUpdating("started"), (error: unknown) => {
      console.warn("[settings] computer update failed", error instanceof Error ? error.name : typeof error);
      setUpdating("failed");
    });
  };
  const control = (row: SystemVersionRow): ReactNode => {
    if (row.action === "update-computer" && onUpdateComputer) {
      return (
        <span className="mx-system__action">
          {updating === "failed" ? <span role="alert" className="mx-settings-row__description">Could not start the update. Try again.</span> : null}
          <button type="button" className="mx-button mx-button--primary" disabled={updating === "busy" || updating === "started"} onClick={startUpdate}>
            {updating === "busy" || updating === "started" ? "Updating…" : "Update"}
          </button>
        </span>
      );
    }
    if (row.action === "restart-desktop" && onRestartDesktop) {
      return <button type="button" className="mx-button mx-button--primary" onClick={onRestartDesktop}>Restart to update</button>;
    }
    if (row.id === "computer" && computer.managedByOwner && computer.availableVersion) {
      return <span className="mx-settings-row__description">Updates are managed by its owner</span>;
    }
    return row.badge ? <span className="mx-system__badge">{row.badge}</span> : undefined;
  };
  const channelLabel = channel ? CHANNEL_LABELS[channel] ?? null : null;
  return (
    <div className="mx-system">
      <section aria-label="Versions">
        <SettingsCard title="Versions" description="Desktop and cloud update separately; one notice at a time.">
          {rows.map((row) => <SettingsRow key={row.id} label={row.label} description={row.detail} control={control(row)} />)}
        </SettingsCard>
      </section>
      <SettingsCard title="Updates">
        <SettingsRow
          label="Update channel"
          description="Where this computer gets its updates. Security updates always install."
          control={<span className="mx-system__value">{channelLabel ?? "Unknown"}</span>}
        />
      </SettingsCard>
      {onExport || onRestart ? (
        <SettingsCard title="Diagnostics">
          {onExport ? (
            <SettingsRow
              label="Export my data"
              description="Files, chats and settings as a .zip"
              control={<button type="button" className="mx-button" onClick={onExport}>Export</button>}
            />
          ) : null}
          {onRestart ? (
            <SettingsRow
              label={`Restart ${computer.name}`}
              description="Running agents pause and resume after restart."
              control={<ConfirmAction label="Restart" confirmLabel="Restart now" warning="Restart this computer now?" onConfirm={onRestart} />}
            />
          ) : null}
        </SettingsCard>
      ) : null}
      {details ? (
        <details className="mx-system__details">
          <summary>Details and repair</summary>
          {details}
        </details>
      ) : null}
    </div>
  );
}
