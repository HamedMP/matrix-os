"use client";

/**
 * The system button (spec 2797 → Protected core): one host control, always on
 * the blackboard and never part of a view. Its menu opens Settings, so the
 * owner can connect an AI subscription or manage their account, and switches
 * between the views, so the owner can always leave. It grows with host
 * features (Versions, safe mode) in later layers.
 */
import { useState } from "react";
import { normalizeOsViewMode, type OsViewMode } from "@matrix-os/contracts";
import { LayoutGridIcon, MonitorIcon, Settings as SettingsIcon, SparklesIcon, type LucideIcon } from "@/lib/hugeicons";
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

const VIEWS: Record<OsViewMode, { label: string; Icon: LucideIcon }> = {
  desktop: { label: "Desktop", Icon: MonitorIcon },
  canvas: { label: "Canvas", Icon: LayoutGridIcon },
  blackboard: { label: "Blackboard", Icon: SparklesIcon },
};

export function SystemButton() {
  const mode = useDesktopMode((state) => state.mode);
  const setMode = useDesktopMode((state) => state.setMode);
  const modes = useWebViewModes();
  const [settingsOpen, setSettingsOpen] = useState(false);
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
          <DropdownMenuItem onSelect={() => setSettingsOpen(true)}>
            <SettingsIcon aria-hidden />
            Settings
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
