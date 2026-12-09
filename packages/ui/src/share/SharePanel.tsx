"use client";
import { useState, type ReactNode } from "react";
import { Building2, Globe, Lock, X } from "lucide-react";
import { ModeSwitchConfirm } from "./ModeSwitchConfirm";
import { PrivateTab } from "./PrivateTab";
import { PublicTab, type PublicDraft } from "./PublicTab";
import { BusyStatus, OnDot, ShareButton, ShareTabs, ShareTabsContent, ShareTabsList, ShareTabsTrigger } from "./share-controls";
import { defaultShareTab, privateTabVisible, publicTabVisible, tabIndicators, type ShareTab } from "./share-model";
import type { ShareSiteClient } from "./share-site-client";
import type { ShareController } from "./use-share-controller";
import { useSlugAvailability } from "./use-slug-availability";
import { ShareDialog } from "./ShareDialog";
import { shareAccessRequestSource, useShareAudienceLayout } from "./share-layout";
import { RequestsBanner } from "./RequestsBanner";
import "./share.css";

/** Organization tab content supplied by the host (spec 2689). Hidden when the user has no org. */
export interface ShareOrganizationSlot {
  content: ReactNode;
  shared: boolean;
  /** Readiness of the current build (spec 2689): Can use when `ready`, View only when `blocked`. */
  readiness?: "ready" | "blocked" | null;
  /** Name of the org the app is (or would be) shared with. */
  organizationName?: string;
  /** Turns the org audience on through the org-share flow (approving an access request, B2). */
  enable?: () => void;
}

export interface SharePanelProps {
  share: ShareController;
  appSlug: string;
  appName: string;
  client: ShareSiteClient;
  ownerInitial: string;
  onClose: () => void;
  organization?: ShareOrganizationSlot | null;
  /** Visitor submissions view; hosts pass it only for apps with public forms. */
  submissions?: ReactNode;
}

type VisibleTabs = Record<ShareTab, boolean>;

/** Tabs shown for this app; a stop-only app (Matrix default app) shows only what is shared. */
function visibleTabs(share: ShareController, organization: ShareOrganizationSlot | null | undefined): VisibleTabs {
  return {
    private: privateTabVisible(share.pageMode, share.emailInvitesAvailable, share.allowNewSharing),
    organization: Boolean(organization),
    public: publicTabVisible(share.pageMode, share.allowNewSharing),
  };
}

/** The owner's chosen tab while it still exists, else the tab whose sharing is on. */
function resolveTab(chosen: ShareTab | null, share: ShareController, organization: ShareOrganizationSlot | null | undefined, tabs: VisibleTabs): ShareTab {
  if (chosen && tabs[chosen]) return chosen;
  const fallback = defaultShareTab(share.pageMode, organization?.shared ?? false);
  return tabs[fallback] ? fallback : "public";
}

/** Public-tab draft: server values until the owner edits a field. */
function usePublicDraft(share: ShareController, appName: string) {
  const [edits, setEdits] = useState<Partial<PublicDraft>>({});
  const draft: PublicDraft = {
    slug: share.site?.slug ?? "", title: share.site?.title ?? appName, description: share.site?.description ?? "", metaOpen: false,
    ...edits,
  };
  return { draft, setDraft: (next: Partial<PublicDraft>) => setEdits((current) => ({ ...current, ...next })) };
}

export function SharePanel(props: SharePanelProps) {
  const audience = useShareAudienceLayout();
  if (!audience) return <TabbedSharePanel {...props} />;
  const { share, appSlug, appName, ownerInitial, organization, onClose } = props;
  const requestSource = shareAccessRequestSource();
  const requests = requestSource ? <RequestsBanner source={requestSource} appId={appSlug} organizationName={organization?.organizationName ?? null}
    orgShared={organization?.shared ?? false} {...(organization?.enable ? { enableOrgShare: organization.enable } : {})} /> : null;
  return <ShareDialog share={share} appName={appName} ownerInitial={ownerInitial} onClose={onClose} requests={requests}
    organization={organization ? { content: organization.content, shared: organization.shared, readiness: organization.readiness ?? null } : null}
    accessSettings={<TabbedSharePanel {...props} organization={null} embedded />} />;
}

function TabbedSharePanel({ share, appSlug, appName, client, ownerInitial, onClose, organization, submissions, embedded }: SharePanelProps & { embedded?: boolean }) {
  const [chosenTab, setChosenTab] = useState<ShareTab | null>(null);
  const tabs = visibleTabs(share, organization);
  const tab = resolveTab(chosenTab, share, organization, tabs);
  const [inviteDraft, setInviteDraft] = useState("");
  const { draft, setDraft } = usePublicDraft(share, appName);
  const slugState = useSlugAvailability({ client, appSlug, slug: draft.slug, currentSlug: share.site?.slug ?? null, conflict: share.slugConflict });
  const metadata = { title: draft.title.trim() || appName, description: draft.description.trim(), slug: draft.slug || null };
  const publish = () => void share.request({ to: "public", metadata });
  const confirm = async () => {
    const target = share.pendingSwitch?.to;
    if (!await share.confirmSwitch()) return;
    if (target === "private_email") setInviteDraft("");
  };
  return <section aria-label="Share app" className="matrix-share flex max-h-[inherit] min-h-0 w-full flex-col rounded-[14px]">
    {embedded ? null : <header className="flex shrink-0 items-center justify-between pb-0.5 pl-4 pr-2.5 pt-2.5">
      <h2 className="m-0 text-[15px] font-semibold tracking-[-0.01em]">Share</h2>
      <ShareButton variant="ghost" size="icon" className="size-9 rounded-lg" aria-label="Close" onClick={onClose}><X className="size-4" /></ShareButton>
    </header>}
    <ShareTabs value={tab} onValueChange={(value) => setChosenTab(value as ShareTab)} className="flex min-h-0 flex-col gap-3.5 overflow-y-auto overscroll-contain px-4 pb-4 pt-2">
      <ShareTabBar share={share} organization={organization} tabs={tabs} />
      <LoadState share={share} />
      {tabs.private ? <ShareTabsContent value="private" className="outline-none">
        <PrivateTab share={share} ownerInitial={ownerInitial} appUrl={share.site ? `https://matrix.page/${share.site.id}` : null}
          draft={inviteDraft} setDraft={setInviteDraft} />
      </ShareTabsContent> : null}
      {organization ? <ShareTabsContent value="organization" className="outline-none">{organization.content}</ShareTabsContent> : null}
      {tabs.public ? <ShareTabsContent value="public" className="outline-none">
        <PublicTab share={share} draft={draft} setDraft={setDraft} slugState={slugState} onPublish={publish}
          onSaveDetails={() => void share.saveDetails(metadata)} submissions={submissions} />
      </ShareTabsContent> : null}
      {share.pendingSwitch && share.pageMode !== "none" ? <ModeSwitchConfirm
        current={share.pageMode} target={share.pendingSwitch.to} invitedCount={share.invitationsNextCursor || share.invitationsPaged || !share.emailInvitesAvailable ? null : share.invitations.filter((invitation) => invitation.state === "pending" || invitation.state === "accepted").length}
        pending={share.operation === "switch"} error={share.error?.operation === "switch" ? share.error.message : null}
        onConfirm={() => void confirm()} onCancel={share.cancelSwitch} /> : null}
    </ShareTabs>
  </section>;
}

/** Tabs are navigation only; the dot shows which sharing is on. */
function ShareTabBar({ share, organization, tabs }: { share: ShareController; organization?: ShareOrganizationSlot | null; tabs: VisibleTabs }) {
  if (!tabs.private && !tabs.organization && !tabs.public) return null;
  const dots = tabIndicators(share.pageMode, organization?.shared ?? false);
  return <ShareTabsList aria-label="Sharing options">
    {tabs.private ? <ShareTabsTrigger value="private"><Lock aria-hidden="true" className="size-[15px]" /><span className="min-w-0 truncate">Private</span>{dots.private ? <OnDot /> : null}</ShareTabsTrigger> : null}
    {organization ? <ShareTabsTrigger value="organization"><Building2 aria-hidden="true" className="size-[15px]" /><span className="min-w-0 truncate">Organization</span>{dots.organization ? <OnDot /> : null}</ShareTabsTrigger> : null}
    {tabs.public ? <ShareTabsTrigger value="public"><Globe aria-hidden="true" className="size-[15px]" /><span className="min-w-0 truncate">Public</span>{dots.public ? <OnDot /> : null}</ShareTabsTrigger> : null}
  </ShareTabsList>;
}

function LoadState({ share }: { share: ShareController }) {
  if (share.loading) return <BusyStatus label="Loading" className="justify-center py-1" />;
  if (!share.loadFailed) return null;
  return <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--share-border)] p-2.5">
    <p role="alert" className="m-0 text-xs">Couldn’t load.</p>
    <ShareButton size="sm" onClick={share.retry}>Retry</ShareButton>
  </div>;
}
