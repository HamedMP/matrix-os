"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { harnessRowStatusFromSnapshot } from "@matrix-os/ui/provider-harness-status";
import {
  ACCOUNT_SCREEN,
  accountUsageRows,
  ageLabel,
  signOutLabel,
  harnessRowsFromSnapshot,
  providerRowDetail,
  settingsComputerDetail,
  settingsComputerOf,
  settingsComputersSubtitle,
  settingsComputerStatus,
  type SettingsComputerTone,
  type StudioComputer,
} from "@matrix-os/contracts/mobile";

import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useAppearanceMode } from "@/hooks/use-appearance-mode";
import { TerminalAgentLogo } from "@/components/terminal/TerminalAgentLogo";
import { isTerminalAgentId } from "@/components/terminal/terminal-agent-options";
import { createProviderSettingsTransport } from "@/lib/provider-settings-transport";
import type { ShellAccount } from "@/lib/shell-account";
import { useShellSignOut } from "@/lib/use-shell-sign-out";
import { useMobileShellStore } from "@/stores/mobile-shell-store";
import { AddGlyph, BackGlyph, ChevronGlyph, CloudGlyph, DeleteGlyph, DownloadGlyph, LaptopGlyph, ServerGlyph, SignOutGlyph, type MobileIcon } from "../m/icons";

/** M12.4 kind icons, as Native's computerIcon and the Studio computer cards. */
const COMPUTER_KIND_GLYPH: Partial<Record<StudioComputer["kind"], MobileIcon>> = { owned: LaptopGlyph, self_hosted: ServerGlyph };
import { WebPushSettingsRow } from "../web-push/WebPushSettingsRow";
import { PairComputer } from "./PairComputer";
import { useNow } from "./use-now";
import { WebSegmented } from "./WebSegmented";
import { fleetQueryKey, WebFleetAccountCard } from "./WebFleetScreen";
import { readFleet } from "./web-mobile-reach";
import { setWebMobileReduceMotion, useWebMobileReduceMotion } from "./web-mobile-reduce-motion";

export function ScreenHeader({ title, back, subtitle, onBack, action }: {
  title: string;
  back: string;
  subtitle?: string;
  onBack: () => void;
  /** A trailing nav-bar action, as Native's (e.g. M12.4's + Add computer). */
  action?: { label: string; icon: MobileIcon; onPress: () => void };
}) {
  return (
    <header className="px-4 pt-[max(env(safe-area-inset-top),12px)]">
      <div className="flex items-center justify-between">
        <button type="button" aria-label="Back" onClick={onBack} className="-ml-2 flex min-h-11 items-center gap-1 text-sm">
          <BackGlyph className="size-5" aria-hidden />
          {back}
        </button>
        {action ? (
          <button type="button" aria-label={action.label} onClick={action.onPress} className="-mr-2 flex size-11 items-center justify-center">
            <action.icon className="size-6" aria-hidden />
          </button>
        ) : null}
      </div>
      <h1 className="text-[30px] font-semibold leading-[41px]">{title}</h1>
      {subtitle ? <p className="text-sm text-muted-foreground">{subtitle}</p> : null}
    </header>
  );
}

function SectionTitle({ children }: { children: string }) {
  return <h2 className="px-4 pb-2 pt-4 text-xs font-medium text-muted-foreground">{children}</h2>;
}

// Theme status tokens, so Dark and custom themes follow.
const DOT: Record<SettingsComputerTone, string> = { online: "bg-success", waiting: "bg-[var(--info)]", offline: "bg-muted-foreground/50" };
const WORD: Record<SettingsComputerTone, string> = { online: "text-muted-foreground", waiting: "text-[var(--info-text)]", offline: "text-muted-foreground" };

/** M12.4 Computers `3233:10646` on Web Mobile: the same rows as Native, then Add a computer with its code (M19). */
export function ComputersScreen({ computers, onBack }: { computers: readonly StudioComputer[]; onBack: () => void }) {
  const [pairing, setPairing] = useState(false);
  const now = useNow(30_000);
  const select = useMobileShellStore((state) => state.select);
  const setTab = useMobileShellStore((state) => state.setTab);
  if (pairing) return <PairComputer onBack={() => setPairing(false)} />;
  const rows = computers.map(settingsComputerOf);
  // A row opens Studio on that computer (there is no per-computer settings page yet).
  const openInStudio = (id: string) => {
    select(id);
    setTab("studio");
  };
  return (
    <div className="flex flex-1 flex-col overflow-y-auto pb-4">
      <ScreenHeader title="Computers" back="Settings" subtitle={settingsComputersSubtitle(rows)} onBack={onBack} action={{ label: "Add computer", icon: AddGlyph, onPress: () => setPairing(true) }} />
      <ul className="mt-2 flex flex-col">
        {rows.map((computer) => {
          const status = settingsComputerStatus(computer);
          const Kind = COMPUTER_KIND_GLYPH[computer.kind] ?? CloudGlyph;
          return (
            <li key={computer.id} className={computer.state === "offline" ? "opacity-60" : undefined}>
              <button type="button" onClick={() => openInStudio(computer.id)} className="flex min-h-[64px] w-full items-center gap-3 px-4 text-left">
                <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-secondary"><Kind className="size-5" aria-hidden /></span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-base">{computer.label}</span>
                  <span className="line-clamp-2 text-xs text-muted-foreground">{settingsComputerDetail(computer, (at) => ageLabel(at, now))}</span>
                </span>
                <span className={`flex items-center gap-1.5 text-sm ${WORD[status.tone]}`}>
                  <span aria-hidden="true" className={`size-2 rounded-full ${DOT[status.tone]}`} />
                  {status.word}
                </span>
                <ChevronGlyph className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
      <Button variant="secondary" className="mx-4 mt-3 min-h-12 text-base font-semibold" onClick={() => setPairing(true)}>
        <AddGlyph className="size-5" aria-hidden />
        Add a computer
      </Button>
    </div>
  );
}

const THEME_OPTIONS = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
] as const;

/**
 * M12.7 Appearance `3233:10999` on Web Mobile: Theme and Motion. Terminal theme,
 * Text size and App icon are Native rows (Dynamic Type, alternate app icons).
 */
export function AppearanceScreen({ onBack }: { onBack: () => void }) {
  const appearance = useAppearanceMode();
  const motion = useWebMobileReduceMotion();
  const [motionError, setMotionError] = useState(false);
  const changeMotion = (enabled: boolean) => {
    try {
      setWebMobileReduceMotion(enabled);
      setMotionError(false);
    } catch (error: unknown) {
      console.warn("[web-mobile] Reduce motion preference could not be saved", error instanceof Error ? error.name : "unknown_error");
      setMotionError(true);
    }
  };
  return (
    <div className="flex flex-1 flex-col overflow-y-auto pb-4">
      <ScreenHeader title="Appearance" back="Settings" onBack={onBack} />
      <SectionTitle>Theme</SectionTitle>
      <div className="px-4">
        <WebSegmented label="Theme" options={THEME_OPTIONS} selected={appearance.value.mode} onSelect={(mode) => { if (!appearance.busy) void appearance.change({ mode }); }} />
        {appearance.error ? <p role="alert" className="pt-2 text-sm text-destructive">{appearance.error}</p> : null}
      </div>
      <SectionTitle>Motion and text</SectionTitle>
      <div className="mx-4 flex min-h-[60px] items-center justify-between rounded-[12px] border border-border px-4">
        <span className="flex flex-col py-2">
          <span className="text-base">Reduce motion</span>
          <span className="text-xs text-muted-foreground">{motion.systemEnabled ? "On in your device settings" : "Skips the animation after approving"}</span>
        </span>
        <Switch aria-label="Reduce motion" checked={motion.enabled} disabled={motion.systemEnabled} onCheckedChange={changeMotion} />
      </div>
      {motionError ? <p role="alert" className="px-4 pt-2 text-sm text-destructive">Couldn&apos;t save Reduce motion. Try again.</p> : null}
    </div>
  );
}

/** M12.6 on Web Mobile: this browser's push, then the shared notification settings. */
export function NotificationsScreen({ onBack, onOpenAll }: { onBack: () => void; onOpenAll: () => void }) {
  return (
    <div className="flex flex-1 flex-col overflow-y-auto">
      <ScreenHeader title="Notifications" back="Settings" onBack={onBack} />
      <div className="px-4">
        <WebPushSettingsRow />
        <button type="button" onClick={onOpenAll} className="flex min-h-[52px] w-full items-center text-left text-base">All notification settings</button>
      </div>
    </div>
  );
}

const providerTransport = createProviderSettingsTransport();

/** This computer's V3 provider snapshot, the same data the desktop Agents & providers and Accounts pages read. */
function useProviderSnapshot() {
  return useQuery({
    queryKey: ["web-mobile-provider-snapshot"],
    queryFn: ({ signal }) => providerTransport.getSnapshot(signal),
    staleTime: 30_000,
  }).data ?? null;
}

/** The harness rows, shared with Native's M12.5 derivation. */
export function useProviderRows() {
  const snapshot = useProviderSnapshot();
  return snapshot ? harnessRowsFromSnapshot(snapshot, (harness) => harnessRowStatusFromSnapshot(harness, snapshot)) : null;
}

/**
 * Every account's usage, worded like the desktop Accounts page. Where mission
 * control reports an account's 5-hour and weekly windows (the fleet), they follow.
 * V3 carries one allowance per account; the windows come from `agents.fleet.get`.
 */
function UsageSection({ home }: { home: StudioComputer | null }) {
  const snapshot = useProviderSnapshot();
  const fleet = useQuery({
    queryKey: fleetQueryKey(home?.id ?? ""),
    queryFn: () => readFleet(home!),
    enabled: home !== null,
    retry: false,
  });
  const now = useNow(30_000);
  const rows = snapshot ? accountUsageRows(snapshot) : null;
  if (!rows || rows.length === 0) return null;
  return (
    <section aria-label="Usage">
      <SectionTitle>Usage</SectionTitle>
      <ul className="flex flex-col">
        {rows.map((row) => (
          <li key={row.id} aria-label={row.account} className="flex flex-col gap-1 px-4 py-2">
            <span className="flex items-center justify-between">
              <span className="text-base">{row.account}</span>
              <span className="text-sm font-medium">{row.primary}</span>
            </span>
            {row.usedPct !== null ? (
              <span role="meter" aria-label={`${row.account} used`} aria-valuenow={row.usedPct} aria-valuemin={0} aria-valuemax={100} className="h-1.5 overflow-hidden rounded-full bg-secondary">
                <span className={`block h-full rounded-full ${row.usedPct >= 80 ? "bg-warning" : "bg-success"}`} style={{ width: `${row.usedPct}%` }} />
              </span>
            ) : null}
            <span className="text-xs text-muted-foreground">{[row.harness, row.secondary, row.stale ? "May be out of date" : null].filter(Boolean).join(" · ")}</span>
          </li>
        ))}
      </ul>
      {fleet.data && fleet.data.accounts.length > 0 ? (
        <div className="flex flex-col gap-2 px-4 pt-2">
          <p className="text-xs text-muted-foreground">5-hour and weekly windows</p>
          {fleet.data.accounts.map((account) => <WebFleetAccountCard key={account.accountId} account={account} now={now} />)}
        </div>
      ) : null}
    </section>
  );
}

/**
 * M12.5 Agents and providers `3233:10782` on Web Mobile: each harness, its
 * account and what pays for its runs. Sign in and every other change open the
 * shared Agents & providers settings.
 */
export function ProvidersScreen({ home, onBack, onOpenSettings }: { home: StudioComputer | null; onBack: () => void; onOpenSettings: () => void }) {
  const rows = useProviderRows();
  return (
    <div className="flex flex-1 flex-col overflow-y-auto pb-4">
      <ScreenHeader title="Agents and providers" back="Settings" subtitle="Harnesses, accounts and what pays for each run" onBack={onBack} />
      <SectionTitle>Harnesses</SectionTitle>
      {rows === null ? <p className="px-4 text-sm text-muted-foreground">Loading…</p> : rows.length === 0 ? <p className="px-4 text-sm text-muted-foreground">No harnesses on this computer yet.</p> : (
        <ul className="flex flex-col">
          {rows.map((row) => (
            <li key={row.id} aria-label={row.name} className="flex min-h-[60px] items-center gap-3 px-4">
              <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-[10px] border border-border">
                {row.kind && isTerminalAgentId(row.kind) ? <TerminalAgentLogo agent={row.kind} /> : null}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-base">{row.name}</span>
                <span className="truncate text-xs text-muted-foreground">{providerRowDetail(row)}</span>
              </span>
              {row.paidThrough ? <span className="text-sm text-muted-foreground">{`Paid through ${row.paidThrough}`}</span> : row.canSignIn ? (
                <Button variant="ghost" className="min-h-11 text-warning" onClick={onOpenSettings}>Sign in</Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <UsageSection home={home} />
      <Button type="button" variant="ghost" onClick={onOpenSettings} className="mx-4 mt-3 min-h-11 justify-start text-base">All agent and provider settings</Button>
    </div>
  );
}

/**
 * M12.10 Account `3233:11519` on Web Mobile: who is signed in, and Sign out.
 * Export and delete are Native-only today (Web Desktop has neither).
 */
/** M12.11: export and deletion live on the platform's own page, the one Web Desktop's account menu opens. */
const ACCOUNT_PAGE_URL = "https://app.matrix-os.com/account/delete";

function AccountRow({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <li className="flex min-h-[52px] items-center gap-3 border-b border-border px-4 py-2 last:border-b-0">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-base">{label}</span>
        {detail ? <span className="truncate text-xs text-muted-foreground">{detail}</span> : null}
      </span>
      <span className="truncate text-sm text-muted-foreground">{value}</span>
    </li>
  );
}

/** M12.10 Account `3233:11519`: who is signed in, export, sign out of this device, and a separate Delete account. */
export function AccountScreen({ account, onBack }: { account: ShellAccount | null; onBack: () => void }) {
  const signOut = useShellSignOut();
  return (
    <div className="flex flex-1 flex-col overflow-y-auto pb-4">
      <ScreenHeader title={ACCOUNT_SCREEN.title} back="Settings" onBack={onBack} />
      {account ? (
        <ul aria-label={ACCOUNT_SCREEN.title} className="mx-4 mt-2 overflow-hidden rounded-[12px] border border-border">
          {account.email ? <AccountRow label={ACCOUNT_SCREEN.email} value={account.email} /> : null}
          <AccountRow label={ACCOUNT_SCREEN.signInMethods} value={account.signInMethods} />
          {account.devices ? <AccountRow label={ACCOUNT_SCREEN.devices} value={String(account.devices.count)} detail={account.devices.detail} /> : null}
        </ul>
      ) : null}
      <h2 className="px-4 pb-2 pt-6 text-xs font-medium text-muted-foreground">{ACCOUNT_SCREEN.yourData}</h2>
      <a href={ACCOUNT_PAGE_URL} target="_blank" rel="noreferrer" className="mx-4 flex min-h-[60px] items-center gap-3 rounded-[12px] border border-border px-4 py-2">
        <span aria-hidden="true" className="flex size-8 items-center justify-center rounded-md bg-secondary"><DownloadGlyph className="size-5" aria-hidden /></span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-base">{ACCOUNT_SCREEN.exportTitle}</span>
          <span className="text-xs text-muted-foreground">{ACCOUNT_SCREEN.exportDetail}</span>
        </span>
        <ChevronGlyph className="size-4 text-muted-foreground" aria-hidden />
      </a>
      <Button variant="secondary" className="mx-4 mt-6 min-h-12 gap-2 text-base font-semibold" disabled={signOut.signingOut} onClick={() => void signOut.signOut()}>
        <SignOutGlyph className="size-5" aria-hidden />
        {signOut.signingOut ? "Signing out…" : signOutLabel("web")}
      </Button>
      {signOut.error ? <p role="alert" className="mx-4 mt-2 text-sm text-destructive">{signOut.error}</p> : null}
      <a href={ACCOUNT_PAGE_URL} target="_blank" rel="noreferrer" className="mx-4 mt-2 flex min-h-12 items-center justify-center gap-2 rounded-md bg-destructive/10 text-base font-semibold text-destructive">
        <DeleteGlyph className="size-5" aria-hidden />
        {ACCOUNT_SCREEN.deleteAccount}
      </a>
    </div>
  );
}
