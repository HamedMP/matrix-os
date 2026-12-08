"use client";
import { useCallback, useEffect, useState } from "react";
import type { AccessDecisionInput, AccessRequest } from "@matrix-os/contracts";
import { ShareButton } from "./share-controls";

/**
 * Frame L9.3 request banner (3186:135671) for creator-hosted apps (spec 2789 R-23/R-24, B2).
 * A creator-hosted share is org-wide or off (Principle VII), so "Allow" turns the org audience
 * on and records the decision; a higher requested level is shown but not offered.
 *
 * An approval gives access only once the org share is on. Until then the server answers
 * `approving`, and the request stays here telling the owner to turn sharing on.
 */
export interface AccessRequestSource {
  listMine(appId: string): Promise<AccessRequest[]>;
  decide(requestId: string, input: AccessDecisionInput): Promise<AccessRequest>;
}

const LEVEL_WORDS: Record<AccessRequest["requestedLevel"], string> = { view: "view", use: "use", edit: "edit", own: "own" };

function age(iso: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (minutes < 60) return minutes <= 1 ? "just now" : `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}

/** An allowed request gives nobody access until the org share is on; say what is still missing. */
function approvingNote(orgShared: boolean, organizationName: string | null): string {
  if (orgShared) return "Allowed. Access starts as soon as sharing is on.";
  return organizationName
    ? `Allowed, but not shared yet. Turn on sharing with ${organizationName} below to give access.`
    : "Allowed, but not shared yet. Turn on sharing below to give access.";
}

export function RequestsBanner({ source, appId, organizationName, orgShared, enableOrgShare }: {
  source: AccessRequestSource;
  appId: string;
  organizationName: string | null;
  orgShared: boolean;
  /** Turns the org audience on (the existing org-share flow); absent when there is no org. */
  enableOrgShare?: () => void;
}) {
  const [requests, setRequests] = useState<AccessRequest[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(() => {
    let active = true;
    source.listMine(appId)
      .then((next) => { if (active) setRequests(next); })
      .catch((failure: unknown) => {
        console.warn("[share] access requests unavailable", failure instanceof Error ? failure.name : "UnknownError");
        if (active) setRequests([]);
      });
    return () => { active = false; };
  }, [appId, source]);

  // Read again when the org share turns on or off: the platform confirms approvals in flight on this read.
  // react-doctor-disable-next-line react-doctor/no-fetch-in-effect -- owner-only platform read when the dialog opens; stale responses are dropped.
  useEffect(() => load(), [load, orgShared]);

  if (requests.length === 0) return null;
  const decide = (request: AccessRequest, decision: "approve" | "deny") => {
    setBusyId(request.requestId);
    setError(null);
    if (decision === "approve" && !orgShared) enableOrgShare?.();
    // "Allow" is the owner's confirmation that the app is shared with the whole organization.
    const input: AccessDecisionInput = decision === "approve"
      ? { decision, revision: request.revision, confirmOrgWide: true }
      : { decision, revision: request.revision };
    void source.decide(request.requestId, input)
      // An approval still waiting for the org share stays listed, at its new revision.
      .then((decided) => setRequests((current) => decided.state === "approving"
        ? current.map((entry) => (entry.requestId === decided.requestId ? decided : entry))
        : current.filter((entry) => entry.requestId !== request.requestId)))
      .catch((failure: unknown) => {
        console.warn("[share] access decision failed", failure instanceof Error ? failure.name : "UnknownError");
        // The choice stays visible; a 409 means someone else decided first.
        setError("Changed elsewhere · Review");
        load();
      })
      .finally(() => setBusyId(null));
  };
  const now = Date.now();
  return (
    <div className="flex flex-col gap-2" data-testid="share-requests">
      <p className="m-0 text-xs text-[var(--share-subtle-fg)]">{requests.length === 1 ? "1 request waiting" : `${requests.length} requests waiting`}</p>
      {requests.map((request) => (
        <div key={request.requestId} className="flex flex-col gap-2 rounded-lg bg-[var(--share-muted)] p-2.5">
          <div className="text-[13px] font-medium">{request.requester.displayName} asks to {LEVEL_WORDS[request.requestedLevel]}</div>
          <div className="text-xs text-[var(--share-subtle-fg)]">{request.message ? `“${request.message}” · ` : ""}{age(request.createdAt, now)}</div>
          {request.state === "approving"
            ? <div role="status" className="text-xs">{approvingNote(orgShared, organizationName)}</div>
            : organizationName && !orgShared ? <div className="text-xs">Allowing shares it with everyone in {organizationName}.</div> : null}
          <div className="flex justify-end gap-2">
            <ShareButton size="sm" variant="ghost" disabled={busyId !== null} onClick={() => decide(request, "deny")}>Deny</ShareButton>
            {request.state === "approving" ? null : (
              <ShareButton size="sm" variant="primary" disabled={busyId !== null || (!orgShared && !enableOrgShare)} onClick={() => decide(request, "approve")}>
                {request.requestedLevel === "use" || request.requestedLevel === "view" ? "Allow" : "Allow use only"}
              </ShareButton>
            )}
          </div>
        </div>
      ))}
      {error ? <p role="alert" className="m-0 text-xs">{error}</p> : null}
    </div>
  );
}
