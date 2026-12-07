"use client";
import { SharedAppBadge, SHARED_APP_OWNER_CHECK_LABEL } from "@matrix-os/ui/collaborative-app-sharing";
import { NewAppDot, sharedTileLabel } from "@matrix-os/ui/share";
import { PinIcon, PlusIcon, RefreshCwIcon, PencilIcon, EyeOffIcon } from "@/lib/hugeicons";
import { useIconWithFallback } from "@/hooks/useIconWithFallback";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";

interface AppTileProps {
  name: string;
  shared?: boolean;
  needsOwnerCheck?: boolean;
  /** Sharing organization for an org-shared app (badge = its initial and colour). */
  sharedOrganization?: { organizationId: string; name: string } | null;
  /** Newly shared and not opened yet. */
  isNew?: boolean;
  isOpen: boolean;
  onClick: () => void;
  pinned?: boolean;
  onTogglePin?: () => void;
  iconUrl?: string;
  onRegenerateIcon?: () => void;
  onRename?: (newName: string) => void;
  onRemoveFromCanvas?: () => void;
  createApp?: boolean;
  onAddToDesktop?: () => void;
}

export function AppTile({ name, shared, needsOwnerCheck, sharedOrganization, isNew = false, isOpen, onClick, pinned, onTogglePin, iconUrl, onRegenerateIcon, onRename, onRemoveFromCanvas, createApp = false, onAddToDesktop }: AppTileProps) {
  const initial = name.charAt(0).toUpperCase();
  const { showImage, onError: onImgError } = useIconWithFallback(iconUrl);

  const tile = (
    <button
      type="button"
      aria-label={sharedTileLabel(name, sharedOrganization, isNew) + (needsOwnerCheck ? `, ${SHARED_APP_OWNER_CHECK_LABEL}` : "")}
      onClick={onClick}
      data-app-tile
      className="relative flex flex-col items-center gap-1.5 p-1.5 rounded-xl hover:bg-accent/50 transition-colors group"
    >
      <div className="relative">
        {shared ? <SharedAppBadge appName={name} organization={sharedOrganization} /> : null}
        <div
          data-app-icon
          className={`flex size-24 items-center justify-center rounded-[22px] shadow-sm text-2xl font-semibold transition-all overflow-hidden ${
            iconSurfaceClass(Boolean(showImage) && !createApp, isOpen)
          }`}
        >
          {createApp ? (
            <PlusIcon className="size-12" aria-hidden="true" />
          ) : showImage ? (
            // react-doctor-disable-next-line react-doctor/nextjs-no-img-element -- app icon served from a runtime gateway host (/icons/{slug}.png) that cannot be statically configured for next/image
            <img src={iconUrl} alt={name} className="size-full object-contain" onError={onImgError} />
          ) : (
            initial
          )}
        </div>
        {onTogglePin && (
          <span
            // react-doctor-disable-next-line react-doctor/prefer-tag-over-role -- cannot be a native <button>: this pin toggle is nested inside the outer tile <button>, and nesting interactive elements is invalid HTML
            role="button"
            tabIndex={0}
            aria-label={pinned ? "Unpin from dock" : "Pin to dock"}
            aria-pressed={pinned}
            onClick={(e) => {
              e.stopPropagation();
              onTogglePin();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                e.stopPropagation();
                onTogglePin();
              }
            }}
            className={`absolute -top-1.5 -right-1.5 z-10 size-5 flex items-center justify-center rounded-full border transition-all cursor-pointer ${
              pinned
                ? "bg-primary text-primary-foreground border-primary"
                : "bg-card text-muted-foreground border-border opacity-0 group-hover:opacity-100"
            }`}
            title={pinned ? "Unpin from dock" : "Pin to dock"}
          >
            <PinIcon className="size-2.5" />
          </span>
        )}
      </div>
      <span className="text-xs text-white truncate max-w-[100px]">
        {isNew ? <NewAppDot /> : null}{name}
      </span>
      {needsOwnerCheck ? <span className="text-center text-xs text-white">{SHARED_APP_OWNER_CHECK_LABEL}</span> : null}
      {isOpen && (
        <span className="size-1.5 rounded-full bg-primary" />
      )}
    </button>
  );

  const hasContextMenu = onTogglePin || onRegenerateIcon || onRename || onRemoveFromCanvas || onAddToDesktop;
  if (!hasContextMenu) return tile;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        {tile}
      </ContextMenuTrigger>
      <ContextMenuContent>
        {onAddToDesktop && (
          <ContextMenuItem onSelect={onAddToDesktop}>
            <PlusIcon className="size-3.5 mr-2" />
            Add to Desktop
          </ContextMenuItem>
        )}
        {onTogglePin && (
          <ContextMenuItem onSelect={onTogglePin}>
            <PinIcon className="size-3.5 mr-2" />
            {pinned ? "Unpin from Dock" : "Pin to Dock"}
          </ContextMenuItem>
        )}
        {onRegenerateIcon && (
          <ContextMenuItem onSelect={onRegenerateIcon}>
            <RefreshCwIcon className="size-3.5 mr-2" />
            Regenerate Icon
          </ContextMenuItem>
        )}
        {(onRename || onRemoveFromCanvas) && (onTogglePin || onRegenerateIcon) && (
          <ContextMenuSeparator />
        )}
        {onRename && (
          <ContextMenuItem
            onSelect={() => {
              const newName = window.prompt("Rename app:", name);
              if (newName && newName.trim() && newName.trim() !== name) {
                onRename(newName.trim());
              }
            }}
          >
            <PencilIcon className="size-3.5 mr-2" />
            Rename
          </ContextMenuItem>
        )}
        {onRemoveFromCanvas && (
          <ContextMenuItem onSelect={onRemoveFromCanvas}>
            <EyeOffIcon className="size-3.5 mr-2" />
            Remove from canvas
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

function iconSurfaceClass(hasArtwork: boolean, isOpen: boolean): string {
  if (hasArtwork) return "bg-transparent border-0 shadow-none text-foreground";
  return isOpen ? "bg-primary/10 border border-primary/40 text-primary shadow-primary/20 shadow-md"
    : "bg-card border border-border/60 text-foreground group-hover:shadow-md";
}
