"use client";

/**
 * The system button (spec 2797 → Protected core): one host control, always on
 * the blackboard and never part of a view. Its menu opens Settings, so the
 * owner can connect an AI subscription or manage their account, and switches
 * between the views, so the owner can always leave. It also holds recovery:
 * Versions of the open view, and safe mode, which no space or view can hide.
 */
import { useState } from "react";
import { normalizeOsViewMode, type OsViewMode } from "@matrix-os/contracts";
import { ClockIcon, HomeIcon, LayoutGridIcon, MessageSquareIcon, MonitorIcon, Settings as SettingsIcon, ShieldIcon, SparklesIcon, type LucideIcon } from "@/lib/hugeicons";
import { Settings } from "@/components/Settings";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useDesktopMode } from "@/stores/desktop-mode";
import { useWebViewModes } from "../availability";
import { safeModeShortcutLabel } from "./safe-mode";
import { useSafeMode } from "./SafeMode";

const VIEWS: Record<OsViewMode, { label: string; Icon: LucideIcon }> = {
  desktop: { label: "Desktop", Icon: MonitorIcon },
  canvas: { label: "Canvas", Icon: LayoutGridIcon },
  blackboard: { label: "Blackboard", Icon: SparklesIcon },
};

/** Views the system button opens. `home` is left out while home is open. */
export interface SystemPlaces {
  chats?(): void;
  /** Opens the Settings view; calls `fallback` (today's Settings) when it cannot. */
  settings?(fallback: () => void): void;
  home?(): void;
}

export interface SystemButtonProps {
  /** Opens Versions of the open view; left out while there is no view. */
  onVersions?(): void;
  places?: SystemPlaces;
}

export function SystemButton({ onVersions, places }: SystemButtonProps) {
  const safeMode = useSafeMode((state) => state.active);
  const toggleSafeMode = useSafeMode((state) => state.toggle);
  const mode = useDesktopMode((state) => state.mode);
  const setMode = useDesktopMode((state) => state.setMode);
  const modes = useWebViewModes();
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Settings is always reachable: the Settings view when there is one, else today's Settings.
  const openSettings = () => (places?.settings ? places.settings(() => setSettingsOpen(true)) : setSettingsOpen(true));
  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button type="button" className="bb-system" aria-label="System" title="Settings and views" data-host-surface="system">
            <SettingsIcon size={20} aria-hidden />
          </button>
        </DropdownMenuTrigger>
        {/* Not portalled: the menu stays in the host layer and reads the owner's theme tokens. */}
        <DropdownMenuContent portal={false} align="start" className="bb-menu">
          <DropdownMenuItem onSelect={openSettings}>
            <SettingsIcon aria-hidden />
            Settings
          </DropdownMenuItem>
          <PlaceItems places={places} />
          {onVersions ? (
            <DropdownMenuItem onSelect={onVersions}>
              <ClockIcon aria-hidden />
              Versions
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onSelect={toggleSafeMode}>
            <ShieldIcon aria-hidden />
            {safeMode ? "Leave safe mode" : "Safe mode"}
            <span className="bb-menu-hint">{safeModeShortcutLabel()}</span>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup value={mode} onValueChange={(value) => setMode(normalizeOsViewMode(value))}>
            {modes.map((value) => {
              const { label, Icon } = VIEWS[value];
              return (
                <DropdownMenuRadioItem key={value} value={value}>
                  <Icon aria-hidden />
                  {label}
                </DropdownMenuRadioItem>
              );
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {/* Mounted on demand: Settings is heavy and the board should not load it up front. */}
      {settingsOpen ? <Settings open onOpenChange={setSettingsOpen} defaultSection="agents-providers" /> : null}
    </>
  );
}

function PlaceItems({ places }: { places?: SystemPlaces }) {
  return (
    <>
      {places?.home ? (
        <DropdownMenuItem onSelect={places.home}>
          <HomeIcon aria-hidden />
          Home
        </DropdownMenuItem>
      ) : null}
      {places?.chats ? (
        <DropdownMenuItem onSelect={places.chats}>
          <MessageSquareIcon aria-hidden />
          Chats
        </DropdownMenuItem>
      ) : null}
    </>
  );
}
