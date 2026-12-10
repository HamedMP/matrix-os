"use client";

import type { ReactNode } from "react";
import { LogIn, Power, WifiOff } from "lucide-react";

type Tone = "danger" | "warning" | "info";

const TONE: Record<Tone, string> = {
  danger: "var(--danger-text, currentColor)",
  warning: "var(--warning-text, currentColor)",
  info: "var(--info-text, currentColor)",
};

const PRIMARY = "inline-flex h-6 items-center rounded-lg px-2 text-[12px] font-medium";
const PRIMARY_STYLE = { background: "var(--text-primary, var(--foreground, #171717))", color: "var(--bg-surface, var(--background, #fafafa))" };
const SECONDARY = "inline-flex h-6 items-center rounded-lg border px-2 text-[12px] font-medium";
const SECONDARY_STYLE = { background: "var(--bg-surface, var(--background, #fff))", borderColor: "var(--border-strong, rgba(0,0,0,.16))" };
const GHOST = "inline-flex h-6 items-center rounded-lg px-2 text-[12px] font-medium hover:bg-[var(--bg-hover,rgba(0,0,0,.05))]";

interface Action { label: string; onClick: () => void }

/** One centred Browser tab state (Figma 20.6): a tinted icon, a title, one line, then actions. */
function TabState({ tone, icon, title, body, primary, secondary, secondaryGhost = false, children }: {
  tone: Tone;
  icon: ReactNode;
  title: string;
  body: string;
  primary?: Action;
  secondary?: Action;
  secondaryGhost?: boolean;
  children?: ReactNode;
}) {
  return (
    <div role="status" aria-label={title} className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
      <span className="mb-2 inline-flex size-10 items-center justify-center rounded-full"
        style={{ color: TONE[tone], background: `color-mix(in srgb, ${TONE[tone]} 12%, transparent)` }}>
        {icon}
      </span>
      <p className="text-[15px] font-semibold">{title}</p>
      <p className="max-w-[320px] text-[12px]" style={{ color: "var(--text-secondary, var(--muted-foreground))" }}>{body}</p>
      <div className="mt-1 flex items-center gap-2">
        {primary ? <button type="button" data-variant="primary" className={PRIMARY} style={PRIMARY_STYLE} onClick={primary.onClick}>{primary.label}</button> : null}
        {secondary ? (
          <button type="button" className={secondaryGhost ? GHOST : SECONDARY} style={secondaryGhost ? undefined : SECONDARY_STYLE} onClick={secondary.onClick}>{secondary.label}</button>
        ) : null}
      </div>
      {children}
    </div>
  );
}

function clock(ms: number): string {
  const at = new Date(ms);
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

/** The tab's route dropped. Matrix never sends it through another network on its own. */
export function RouteLostState({ computerName, since, onRetry, onOpenViaMac }: {
  computerName: string;
  since?: number;
  onRetry?: () => void;
  onOpenViaMac?: () => void;
}) {
  return (
    <TabState
      tone="danger"
      icon={<WifiOff size={18} aria-hidden="true" />}
      title={`Route to ${computerName} lost`}
      body={`No automatic fallback${since ? ` · paused at ${clock(since)}` : ""}.`}
      primary={onRetry ? { label: "Retry", onClick: onRetry } : undefined}
      secondary={onOpenViaMac ? { label: "Open via This computer", onClick: onOpenViaMac } : undefined}
    />
  );
}

/** The routing computer is offline: wake it, or pick another route. */
export function ComputerOfflineState({ computerName, onWake, onOpenVia, children }: {
  computerName: string;
  onWake?: () => void;
  onOpenVia: () => void;
  /** The Open on picker, when the user asked for it. */
  children?: ReactNode;
}) {
  return (
    <TabState
      tone="warning"
      icon={<Power size={18} aria-hidden="true" />}
      title={`${computerName} is offline`}
      body={`Routed via ${computerName} · wake or switch computer.`}
      primary={onWake ? { label: "Wake computer", onClick: onWake } : undefined}
      secondary={{ label: "Open via…", onClick: onOpenVia }}
    >
      {children}
    </TabState>
  );
}

/** The site wants a sign-in in that computer's browser profile. */
export function SignInNeededState({ computerName, onSignIn, onManageProfile }: {
  computerName: string;
  onSignIn: () => void;
  onManageProfile?: () => void;
}) {
  return (
    <TabState
      tone="info"
      icon={<LogIn size={18} aria-hidden="true" />}
      title={`Sign-in needed in ${computerName}'s profile`}
      body="Sign-ins are per computer · agents ask when login needed."
      primary={{ label: "Sign in here", onClick: onSignIn }}
      secondary={onManageProfile ? { label: "Manage profile", onClick: onManageProfile } : undefined}
      secondaryGhost
    />
  );
}
