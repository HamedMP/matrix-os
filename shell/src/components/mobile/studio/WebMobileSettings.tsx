"use client";

import { useState } from "react";
import { profileDetail, profileInitials, SETTINGS_HOME_ROWS, type SettingsRowId, type StudioComputer } from "@matrix-os/contracts/mobile";

import { Settings } from "@/components/Settings";
import { useTheme } from "@/hooks/useTheme";
import { isSelfHostedRuntime } from "@/lib/self-host-mode";
import { useShellProfile } from "@/lib/shell-profile";
import { useMobileShellStore } from "@/stores/mobile-shell-store";
import { BackGlyph } from "../m/icons";
import { WebPushSettingsRow } from "../web-push/WebPushSettingsRow";
import { PairComputer } from "./PairComputer";

type SharedSection = "agents-providers" | "notifications" | "appearance" | "identity-personality" | "billing";

/** Rows whose screen is the shared Settings section (Web Desktop's), opened over Web Mobile. */
const SHARED_SECTION: Partial<Record<SettingsRowId, SharedSection>> = {
  providers: "agents-providers",
  appearance: "appearance",
  identity: "identity-personality",
  billing: "billing",
};

// swarm-stub: Account (sign out, export, delete; M12.10/M12.11) lands with a shared sign-out hook.
const WEB_ROWS: ReadonlySet<SettingsRowId> = new Set<SettingsRowId>(
  ["computers", "providers", "rabbits", "notifications", "appearance", "identity", ...(isSelfHostedRuntime() ? [] : ["billing" as const])],
);

function ScreenHeader({ title, back, onBack }: { title: string; back: string; onBack: () => void }) {
  return (
    <header className="px-4 pt-[max(env(safe-area-inset-top),12px)]">
      <button type="button" aria-label="Back" onClick={onBack} className="-ml-2 flex min-h-11 items-center gap-1 text-sm">
        <BackGlyph className="size-5" aria-hidden />
        {back}
      </button>
      <h1 className="pb-2 text-[30px] font-semibold leading-[41px]">{title}</h1>
    </header>
  );
}

function Row({ id, label, value, onPress }: { id: string; label: string; value?: string; onPress: () => void }) {
  return (
    <button type="button" data-settings-row={id} onClick={onPress} className="flex min-h-[52px] w-full items-center justify-between border-b border-border px-4 text-left last:border-b-0">
      <span className="text-base">{label}</span>
      {value ? <span className="text-sm text-muted-foreground">{value}</span> : null}
    </button>
  );
}

/** M12.4 on Web Mobile: each computer, then Add a computer with its code (M19). */
function ComputersScreen({ computers, onBack }: { computers: readonly StudioComputer[]; onBack: () => void }) {
  const [pairing, setPairing] = useState(false);
  if (pairing) return <PairComputer onBack={() => setPairing(false)} />;
  return (
    <div className="flex flex-1 flex-col overflow-y-auto">
      <ScreenHeader title="Computers" back="Settings" onBack={onBack} />
      <div className="mx-4 overflow-hidden rounded-[12px] border border-border">
        {computers.map((computer) => (
          <div key={computer.id} className="flex min-h-[52px] items-center justify-between border-b border-border px-4">
            <span className="text-base">{computer.label}</span>
            <span className="text-sm text-muted-foreground">{computer.availability === "available" ? "Connected" : "Offline"}</span>
          </div>
        ))}
        <button type="button" onClick={() => setPairing(true)} className="flex min-h-[60px] w-full flex-col justify-center px-4 text-left">
          <span className="text-base">Add a computer</span>
          <span className="text-xs text-muted-foreground">Pair a laptop, server or Pi with its code</span>
        </button>
      </div>
    </div>
  );
}

/** M12.6 on Web Mobile: this browser's push, then the shared notification settings. */
function NotificationsScreen({ onBack, onOpenAll }: { onBack: () => void; onOpenAll: () => void }) {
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

/** M12.2 Settings home `3233:10423` on Web Mobile, from the same rows as Native. */
export function WebMobileSettings({ computers, onBack }: { computers: readonly StudioComputer[]; onBack: () => void }) {
  const profile = useShellProfile();
  const theme = useTheme();
  const setTab = useMobileShellStore((state) => state.setTab);
  const [screen, setScreen] = useState<"home" | "computers" | "notifications">("home");
  const [section, setSection] = useState<SharedSection | null>(null);

  // Mounted only while open: the shared Settings loads its sections' data on mount.
  const sharedSettings = section ? <Settings open onOpenChange={(open) => { if (!open) setSection(null); }} defaultSection={section} /> : null;
  if (screen === "computers") return <ComputersScreen computers={computers} onBack={() => setScreen("home")} />;
  if (screen === "notifications") {
    return (
      <>
        <NotificationsScreen onBack={() => setScreen("home")} onOpenAll={() => setSection("notifications")} />
        {sharedSettings}
      </>
    );
  }

  const values: Partial<Record<SettingsRowId, string>> = {
    computers: String(computers.length),
    ...(theme.mode ? { appearance: theme.mode === "dark" ? "Dark" : "Light" } : {}),
  };
  const open = (id: SettingsRowId) => {
    const shared = SHARED_SECTION[id];
    if (shared) setSection(shared);
    else if (id === "computers") setScreen("computers");
    else if (id === "notifications") setScreen("notifications");
    else if (id === "rabbits") setTab("rabbits");
  };
  const display = profile.name ?? profile.email;
  const detail = profileDetail(profile.name ? profile.email : null, null);

  return (
    <div className="flex flex-1 flex-col gap-4 overflow-y-auto pb-4">
      <ScreenHeader title="Settings" back="More" onBack={onBack} />
      {display ? (
        <button type="button" onClick={() => setSection("identity-personality")} className="mx-4 flex min-h-[72px] items-center gap-3 rounded-[12px] border border-border px-4 text-left">
          <span aria-hidden="true" className="flex size-12 items-center justify-center rounded-full bg-blue-500 font-semibold text-white">{profileInitials(display)}</span>
          <span className="flex min-w-0 flex-col">
            <span className="truncate font-semibold">{display}</span>
            {detail ? <span className="truncate text-xs text-muted-foreground">{detail}</span> : null}
          </span>
        </button>
      ) : null}
      {SETTINGS_HOME_ROWS.map((card) => card.filter((row) => WEB_ROWS.has(row.id))).filter((card) => card.length > 0).map((card) => (
        <div key={card[0]!.id} className="mx-4 overflow-hidden rounded-[12px] border border-border">
          {card.map((row) => <Row key={row.id} id={row.id} label={row.label} value={values[row.id]} onPress={() => open(row.id)} />)}
        </div>
      ))}
      {sharedSettings}
    </div>
  );
}
