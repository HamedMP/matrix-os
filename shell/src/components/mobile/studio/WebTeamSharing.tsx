"use client";

import { useState } from "react";
import { MOBILE_SHARING_COPY, type MobileInvitationView, type MobileSharedGroup, type MobileSharedRow } from "@matrix-os/contracts/mobile";

import { Button } from "@/components/ui/button";
import { ChevronGlyph } from "../m/icons";
import { ScreenHeader } from "./WebMobileSettingsScreens";

function Avatar({ initial, size }: { initial: string; size: "sm" | "md" }) {
  return <span aria-hidden="true" className={`flex shrink-0 items-center justify-center rounded-full bg-secondary font-medium ${size === "md" ? "size-[30px] text-sm" : "size-[22px] text-xs"}`}>{initial}</span>;
}

/** One invitation, open (Figma 100.10 frame 1): who, what, where, what you'll get, the phone note, Decline and Accept. */
function InvitationCard({ view, busy, onDecide }: { view: MobileInvitationView; busy: boolean; onDecide: (view: MobileInvitationView, choice: "accept" | "decline") => void }) {
  return (
    <article aria-label={view.title} data-testid={`web-invitation-${view.key}`} className="ph-no-capture flex flex-col gap-2.5 rounded-[14px] border border-border p-4">
      <div className="flex items-center gap-2.5">
        <Avatar initial={view.initial} size="md" />
        <div className="flex min-w-0 flex-col">
          <h3 className="text-sm font-medium">{view.title}</h3>
          <span className="flex items-center gap-1.5 text-xs">
            {view.role ? <span className="rounded bg-secondary px-1">{view.role}</span> : null}
            <span className="text-muted-foreground">{view.kind}</span>
          </span>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{view.where}</p>
      <div className="rounded-[10px] bg-secondary p-2.5">
        <p className="text-xs font-medium">{MOBILE_SHARING_COPY.whatYoullGet}</p>
        <p className="text-xs">{view.whatYoullGet}</p>
      </div>
      <p className="rounded-[10px] bg-secondary p-2.5 text-xs">{view.note}</p>
      {view.decision ? (
        <div className="flex gap-2">
          {view.canDecline ? <Button variant="secondary" className="min-h-10 flex-1" disabled={busy} onClick={() => onDecide(view, "decline")}>{MOBILE_SHARING_COPY.decline}</Button> : null}
          <Button className="min-h-10 flex-1" disabled={busy} onClick={() => onDecide(view, "accept")}>{MOBILE_SHARING_COPY.accept}</Button>
        </div>
      ) : null}
    </article>
  );
}

/** The Inbox's Invitations section on Web Mobile. Nothing opens before Accept. */
export function WebTeamInvitations({ views, deciding, error, onDecide }: {
  views: readonly MobileInvitationView[];
  deciding: string | null;
  error: string | null;
  onDecide: (view: MobileInvitationView, choice: "accept" | "decline") => void;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  if (views.length === 0) return null;
  const open = views.find((view) => view.key === openKey) ?? views[0]!;
  return (
    <section aria-label={MOBILE_SHARING_COPY.invitations} className="flex flex-col gap-2.5 px-4 pb-3">
      <h2 className="text-xs font-medium text-muted-foreground">{MOBILE_SHARING_COPY.invitations}</h2>
      {error ? <p role="alert" className="rounded-md bg-secondary px-3 py-2 text-sm">{error}</p> : null}
      {views.map((view) => view.key === open.key
        ? <InvitationCard key={view.key} view={view} busy={deciding === view.key} onDecide={onDecide} />
        : (
          <button key={view.key} type="button" onClick={() => setOpenKey(view.key)} className="flex min-h-[60px] items-center gap-2.5 rounded-[14px] border border-border p-3 text-left">
            <Avatar initial={view.initial} size="sm" />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-sm">{view.title}</span>
              <span className="text-xs text-muted-foreground">{[view.kind, view.role].filter(Boolean).join(" · ")}</span>
            </span>
            <ChevronGlyph className="size-4 text-muted-foreground" aria-hidden />
          </button>
        ))}
    </section>
  );
}

/** Figma 100.10 frame 2 on Web Mobile: the same groups as the desktop Team section; the phone always opens read only. */
export function WebSharedWithMe({ groups, loading, failed, justAdded, onRetry, onBack, onOpen }: {
  groups: readonly MobileSharedGroup[];
  loading: boolean;
  failed: boolean;
  justAdded: string | null;
  onRetry: () => void;
  onBack: () => void;
  onOpen: (row: MobileSharedRow, group: MobileSharedGroup) => void;
}) {
  return (
    <div className="flex flex-1 flex-col overflow-y-auto pb-4">
      <ScreenHeader title={MOBILE_SHARING_COPY.sharedWithMe} back="More" onBack={onBack} />
      <div className="ph-no-capture flex flex-col gap-4 px-4 pt-2">
        {justAdded ? <p role="status" className="rounded-[10px] bg-secondary px-3 py-2 text-xs">{`${justAdded} added. You can look at it here.`}</p> : null}
        {failed ? (
          <p role="alert" className="flex items-center justify-between rounded-md border border-destructive px-3 py-2 text-sm">
            Couldn&apos;t load what&apos;s shared with you.
            <Button variant="ghost" className="min-h-11" onClick={onRetry}>Retry</Button>
          </p>
        ) : null}
        {!loading && !failed && groups.length === 0 ? <p className="text-sm text-muted-foreground">{MOBILE_SHARING_COPY.empty}</p> : null}
        {groups.map((group) => (
          <section key={group.key} aria-label={`${group.owner} · ${group.computer}`} className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <Avatar initial={group.initial} size="sm" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-sm font-medium">{group.owner}</span>
                <span className="text-xs text-muted-foreground">{group.computer}</span>
              </span>
              <span aria-hidden="true" className={`size-2 rounded-full ${group.availability === "online" ? "bg-success" : "bg-muted-foreground/50"}`} />
              <span className="text-xs text-muted-foreground">{group.availability === "online" ? "Online" : "Offline"}</span>
            </div>
            <ul className="overflow-hidden rounded-[12px] border border-border">
              {group.rows.map((row) => (
                <li key={row.scopeId} className="border-b border-border last:border-b-0">
                  <button type="button" onClick={() => onOpen(row, group)} className="flex min-h-[52px] w-full items-center gap-3 px-4 py-2 text-left">
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-base">{row.title}</span>
                      <span className="text-xs text-muted-foreground">{row.roleLine}</span>
                    </span>
                    <ChevronGlyph className="size-4 text-muted-foreground" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

const READ_ONLY_NOTE: Record<MobileSharedRow["kind"], string> = {
  terminal: MOBILE_SHARING_COPY.terminalInputOff,
  chat: MOBILE_SHARING_COPY.chatReadOnly,
  project: MOBILE_SHARING_COPY.folderReadOnly,
  folder: MOBILE_SHARING_COPY.folderReadOnly,
  file: MOBILE_SHARING_COPY.folderReadOnly,
  app: MOBILE_SHARING_COPY.chatReadOnly,
};

/** Frames 3 and 4: read only on the phone. Until the owner proves the signed read-only binding, it fetches nothing and says so. */
export function WebSharedItem({ row, where, onBack }: { row: MobileSharedRow; where: string; onBack: () => void }) {
  return (
    <div className="flex flex-1 flex-col overflow-y-auto pb-4">
      <ScreenHeader title={row.title} back={MOBILE_SHARING_COPY.sharedWithMe} subtitle={where} onBack={onBack} />
      <div className="flex flex-col gap-3 px-4 pt-3">
        <p role="status" className="rounded-md bg-secondary px-3 py-2 text-sm">{MOBILE_SHARING_COPY.openUnavailable}</p>
        <p className="rounded-[10px] bg-secondary p-3 text-center text-sm text-muted-foreground">{READ_ONLY_NOTE[row.kind]}</p>
      </div>
    </div>
  );
}
