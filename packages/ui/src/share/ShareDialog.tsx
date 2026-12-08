"use client";
import { useState, type ReactNode } from "react";
import { Globe, Link2 } from "lucide-react";
import { Switch } from "../studio/primitives/Switch.js";
import { ModeSwitchConfirm } from "./ModeSwitchConfirm";
import { BusyStatus, InlineError, ShareButton } from "./share-controls";
import { deriveShareAudience, type ShareAudience } from "./share-audience-model";
import type { ShareController } from "./use-share-controller";
import { useCopy } from "./use-copy";
import "./share.css";

/**
 * Frame L9.1 Share an app · people, org, link and public (3186:134649), for
 * creator-hosted apps (spec 2789 R-20, B1). One audience list instead of tabs:
 * the owner, the org row (the existing org-share card, on/off with a level
 * derived from readiness), and the public link. Details (custom path, title,
 * legacy invite-only pages) sit behind "Access settings".
 */
export interface ShareDialogProps {
  share: ShareController;
  appName: string;
  /** Shown as "<name> (you)"; "You" when the host has no display name. */
  ownerName?: string;
  ownerInitial: string;
  /** The org-share card (spec 2689) or null when the user has no organization. */
  organization: { content: ReactNode; shared: boolean; readiness: "ready" | "blocked" | null } | null;
  /** The previous tabbed panel, rendered under "Access settings" for details and legacy pages. */
  accessSettings: ReactNode;
  /** Pending access requests (owner only, L9.3), shown at the top. */
  requests?: ReactNode;
  onClose: () => void;
}

export function ShareDialog({ share, appName, ownerName, ownerInitial, organization, accessSettings, requests, onClose }: ShareDialogProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const siteUrl = share.site && share.site.status === "published" ? `https://matrix.page/${share.site.slug ?? share.site.id}` : null;
  const audience = deriveShareAudience({
    pageMode: share.pageMode,
    siteUrl,
    orgShared: organization?.shared ?? false,
    readiness: organization?.readiness ?? null,
    hasOrganization: organization !== null,
    loading: share.loading,
    loadFailed: share.loadFailed,
    allowNewSharing: share.allowNewSharing,
  });
  const togglePublic = (next: boolean) => {
    if (next) void share.request({ to: "public", metadata: { title: share.site?.title ?? appName, description: share.site?.description ?? "", slug: share.site?.slug ?? null } });
    else void share.unpublish();
  };
  return (
    <section aria-label={`Share ${appName}`} className="matrix-share flex max-h-[inherit] min-h-0 w-full flex-col gap-3 overflow-y-auto rounded-[14px] p-4" data-testid="share-dialog">
      <header>
        <h2 className="m-0 text-[15px] font-semibold">Share “{appName}”</h2>
        <p className="m-0 mt-0.5 text-xs text-[var(--share-subtle-fg)]">Choose who can open it.</p>
      </header>
      {requests}
      <AudienceStatus audience={audience} onRetry={share.retry} />
      <OwnerRow ownerName={ownerName} ownerInitial={ownerInitial} />
      <AudienceRows audience={audience} organization={organization} onTogglePublic={togglePublic} disabled={share.operation !== null} />
      {share.error && ["publish", "unpublish"].includes(share.error.operation) ? <InlineError>{share.error.message}</InlineError> : null}
      {share.pendingSwitch && share.pageMode !== "none" ? (
        <ModeSwitchConfirm current={share.pageMode} target={share.pendingSwitch.to} invitedCount={null}
          pending={share.operation === "switch"} error={share.error?.operation === "switch" ? share.error.message : null}
          onConfirm={() => void share.confirmSwitch()} onCancel={share.cancelSwitch} />
      ) : null}
      {audience.legacyPrivate ? <p className="m-0 text-xs text-[var(--share-subtle-fg)]">This app also has an invite-only page. Manage it under Access settings.</p> : null}
      <button type="button" className="self-start text-xs text-[var(--share-subtle-fg)] underline-offset-2 hover:underline" aria-expanded={settingsOpen} onClick={() => setSettingsOpen((open) => !open)}>
        Access settings
      </button>
      {settingsOpen ? <div data-testid="share-access-settings">{accessSettings}</div> : null}
      <footer className="flex items-center justify-end gap-2 pt-1">
        <CopyLinkButton url={audience.copyUrl} />
        <ShareButton variant="primary" onClick={onClose}>Done</ShareButton>
      </footer>
    </section>
  );
}

function OwnerRow({ ownerName, ownerInitial }: { ownerName?: string; ownerInitial: string }) {
  return (
    <div className="flex items-center gap-2.5 py-1" data-testid="share-owner-row">
      <span aria-hidden="true" className="flex size-7 items-center justify-center rounded-full bg-[var(--share-muted)] text-[11px]">{ownerInitial}</span>
      <span className="min-w-0 flex-1 truncate text-[13px]">{ownerName ? `${ownerName} (you)` : "You"}</span>
      <span className="rounded px-1.5 py-0.5 text-[11px] text-[var(--share-subtle-fg)] ring-1 ring-[var(--share-border)]">Owner</span>
    </div>
  );
}

function AudienceRows({ audience, organization, onTogglePublic, disabled }: {
  audience: ShareAudience;
  organization: ShareDialogProps["organization"];
  onTogglePublic: (next: boolean) => void;
  disabled: boolean;
}) {
  return (
    <div className="flex flex-col divide-y divide-[var(--share-border)] rounded-lg border border-[var(--share-border)]">
      {audience.orgRow.visible && organization ? (
        <div className="flex flex-col gap-1.5 p-2.5" data-testid="share-org-row">
          <div className="flex items-center justify-between text-xs text-[var(--share-subtle-fg)]">
            <span>{audience.orgRow.subtitle}</span>
            {audience.orgRow.level ? <span aria-label={`Org access: ${audience.orgRow.level}`}>{audience.orgRow.level}</span> : null}
          </div>
          {organization.content}
        </div>
      ) : null}
      <div className="flex items-center gap-2.5 p-2.5" data-testid="share-public-row">
        <Globe aria-hidden="true" className="size-4 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium">Public link</div>
          <div className="truncate text-xs text-[var(--share-subtle-fg)]">{audience.publicRow.subtitle}</div>
        </div>
        <Switch checked={audience.publicRow.on} onCheckedChange={onTogglePublic} label="Public link" disabled={!audience.publicRow.togglable || disabled || audience.status !== "ready"} />
      </div>
    </div>
  );
}

function AudienceStatus({ audience, onRetry }: { audience: ShareAudience; onRetry: () => void }) {
  if (audience.status === "loading") return <BusyStatus label="Loading" className="justify-center py-1" />;
  if (audience.status !== "failed") return null;
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--share-border)] p-2.5">
      <p role="alert" className="m-0 text-xs">Couldn’t load sharing.</p>
      <ShareButton size="sm" onClick={onRetry}>Retry</ShareButton>
    </div>
  );
}

function CopyLinkButton({ url }: { url: string | null }) {
  const copy = useCopy();
  if (!url) return null;
  return (
    <ShareButton variant="ghost" onClick={() => copy.copy("link", url)}>
      <Link2 aria-hidden="true" className="size-[15px]" />{copy.label("link", "Copy link")}
    </ShareButton>
  );
}
