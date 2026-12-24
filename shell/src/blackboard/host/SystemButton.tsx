"use client";

/**
 * The system button (spec 2797 → Protected core): one host control, always on
 * the blackboard and never part of a view. Its menu opens Settings, so the
 * owner can connect an AI subscription or manage their account, and switches
 * between the views, so the owner can always leave. It also holds recovery:
 * Versions of the open view, and safe mode, which no space or view can hide.
 */
import { normalizeOsViewMode, type OsViewMode } from "@matrix-os/contracts";
import { ClockIcon, Globe as GlobeIcon, HomeIcon, LayoutGridIcon, MessageSquareIcon, MonitorIcon, Settings as SettingsIcon, ShieldIcon, SparklesIcon, UploadIcon, type LucideIcon } from "../../lib/hugeicons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@matrix-os/ui/dropdown-menu";
import { useBlackboardHost } from "./host-context";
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
  /** Opens what the owner asked on this view and what Matrix did. */
  onConversation?(): void;
  places?: SystemPlaces;
  /** Publishes the open view; left out while there is no view. The host prompt confirms first. */
  onPublish?(visibility: "link" | "gallery"): void;
}

export function SystemButton({ onVersions, onConversation, places, onPublish }: SystemButtonProps) {
  const safeMode = useSafeMode((state) => state.active);
  const toggleSafeMode = useSafeMode((state) => state.toggle);
  const { views: { mode, modes, setMode }, openSettings: openSurfaceSettings } = useBlackboardHost();
  // Settings is always reachable: the Settings view when there is one, else the surface's own Settings.
  const openSettings = () => (places?.settings ? places.settings(openSurfaceSettings) : openSurfaceSettings());
  return (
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
        {onConversation ? (
          <DropdownMenuItem onSelect={onConversation}>
            <MessageSquareIcon aria-hidden />
            Conversation
          </DropdownMenuItem>
        ) : null}
        <PublishItems onPublish={onPublish} />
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

function PublishItems({ onPublish }: Pick<SystemButtonProps, "onPublish">) {
  if (!onPublish) return null;
  return (
    <>
      <DropdownMenuItem onSelect={() => onPublish("link")}>
        <GlobeIcon aria-hidden />
        Publish to matrix.page
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => onPublish("gallery")}>
        <UploadIcon aria-hidden />
        Share to the gallery
      </DropdownMenuItem>
    </>
  );
}
