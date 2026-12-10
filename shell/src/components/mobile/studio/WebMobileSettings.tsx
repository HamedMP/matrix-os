"use client";

import { useState } from "react";
import { billingPlanName, homeComputer, profileDetail, profileInitials, SETTINGS_HOME_ROWS, type SettingsRowId, type StudioComputer } from "@matrix-os/contracts/mobile";

import { Settings } from "@/components/Settings";
import { useAppearanceMode } from "@/hooks/use-appearance-mode";
import { useMatrixBillingAccess } from "@/hooks/useMatrixBillingAccess";
import {
  ChevronGlyph, ComputerGlyph, CreditCardGlyph, KeyGlyph, NotificationGlyph, PaintBoardGlyph, RabbitGlyph, RoboticGlyph, UserGlyph,
  type MobileIcon,
} from "../m/icons";
import { isSelfHostedRuntime } from "@/lib/self-host-mode";
import { useShellAccount } from "@/lib/shell-account";
import { useShellProfile } from "@/lib/shell-profile";
import { useMobileShellStore } from "@/stores/mobile-shell-store";
import { AccountScreen, AppearanceScreen, ComputersScreen, NotificationsScreen, ProvidersScreen, ScreenHeader, useProviderRows } from "./WebMobileSettingsScreens";

type SharedSection = "agents-providers" | "notifications" | "identity-personality" | "billing";
type Screen = "home" | "computers" | "notifications" | "appearance" | "providers" | "account";

/** Rows whose screen is the shared Settings section (Web Desktop's), opened over Web Mobile. */
const SHARED_SECTION: Partial<Record<SettingsRowId, SharedSection>> = {
  identity: "identity-personality",
  billing: "billing",
};
const OWN_SCREEN: Partial<Record<SettingsRowId, Screen>> = { computers: "computers", notifications: "notifications", appearance: "appearance", providers: "providers", account: "account" };
const MODE_LABEL = { system: "System", light: "Light", dark: "Dark" } as const;

// Self-hosted runtimes have no billing and no Clerk session to end.
const WEB_ROWS: ReadonlySet<SettingsRowId> = new Set<SettingsRowId>(
  ["computers", "providers", "rabbits", "notifications", "appearance", "identity", ...(isSelfHostedRuntime() ? [] : ["billing" as const, "account" as const])],
);

// M12.2: the same row icons Native draws.
const ROW_ICON: Record<SettingsRowId, MobileIcon> = {
  computers: ComputerGlyph, providers: RoboticGlyph, rabbits: RabbitGlyph, notifications: NotificationGlyph,
  appearance: PaintBoardGlyph, identity: UserGlyph, billing: CreditCardGlyph, account: KeyGlyph,
};

function Row({ id, label, value, onPress }: { id: SettingsRowId; label: string; value?: string; onPress: () => void }) {
  const Glyph = ROW_ICON[id];
  return (
    <button type="button" data-settings-row={id} onClick={onPress} className="flex min-h-[52px] w-full items-center gap-3 border-b border-border px-4 text-left last:border-b-0">
      <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-md bg-secondary"><Glyph className="size-5" aria-hidden /></span>
      <span className="min-w-0 flex-1 truncate text-base">{label}</span>
      {value ? <span className="text-sm text-muted-foreground">{value}</span> : null}
      <ChevronGlyph className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    </button>
  );
}

/** M12.2 Settings home `3233:10423` on Web Mobile, from the same rows as Native. */
export function WebMobileSettings({ computers, onBack }: { computers: readonly StudioComputer[]; onBack: () => void }) {
  const profile = useShellProfile();
  const account = useShellAccount();
  const entitlement = useMatrixBillingAccess().entitlement;
  const plan = entitlement ? billingPlanName(entitlement.planSlug) : null;
  const appearance = useAppearanceMode();
  const providerRows = useProviderRows();
  const setTab = useMobileShellStore((state) => state.setTab);
  const [screen, setScreen] = useState<Screen>("home");
  const [section, setSection] = useState<SharedSection | null>(null);
  const home = () => setScreen("home");

  // Mounted only while open: the shared Settings loads its sections' data on mount.
  const sharedSettings = section ? <Settings open onOpenChange={(open) => { if (!open) setSection(null); }} defaultSection={section} /> : null;
  if (screen === "computers") return <ComputersScreen computers={computers} onBack={home} />;
  if (screen === "appearance") return <AppearanceScreen onBack={home} />;
  if (screen === "account") return <AccountScreen account={account} onBack={home} />;
  if (screen === "providers") {
    return (
      <>
        <ProvidersScreen home={homeComputer(computers)} onBack={home} onOpenSettings={() => setSection("agents-providers")} />
        {sharedSettings}
      </>
    );
  }
  if (screen === "notifications") {
    return (
      <>
        <NotificationsScreen onBack={home} onOpenAll={() => setSection("notifications")} />
        {sharedSettings}
      </>
    );
  }

  const values: Partial<Record<SettingsRowId, string>> = {
    computers: String(computers.length),
    ...(appearance.loaded ? { appearance: MODE_LABEL[appearance.value.mode] } : {}),
    ...(providerRows ? { providers: `${providerRows.filter((row) => row.ready).length} ready` } : {}),
    ...(plan ? { billing: plan } : {}),
  };
  const open = (id: SettingsRowId) => {
    const shared = SHARED_SECTION[id];
    const own = OWN_SCREEN[id];
    if (shared) setSection(shared);
    else if (own) setScreen(own);
    else if (id === "rabbits") setTab("rabbits");
  };
  const display = profile.name ?? profile.email;
  const detail = profileDetail(profile.name ? profile.email : null, plan);

  return (
    <div className="flex flex-1 flex-col gap-4 overflow-y-auto pb-4">
      <ScreenHeader title="Settings" back="More" onBack={onBack} />
      {display ? (
        <button type="button" onClick={() => setSection("identity-personality")} className="mx-4 flex min-h-[72px] items-center gap-3 rounded-[12px] border border-border px-4 text-left">
          <span aria-hidden="true" className="flex size-12 items-center justify-center rounded-full bg-[var(--info)] font-semibold text-[var(--info-foreground)]">{profileInitials(display)}</span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-semibold">{display}</span>
            {detail ? <span className="truncate text-xs text-muted-foreground">{detail}</span> : null}
          </span>
          <ChevronGlyph className="size-4 shrink-0 text-muted-foreground" aria-hidden />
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
