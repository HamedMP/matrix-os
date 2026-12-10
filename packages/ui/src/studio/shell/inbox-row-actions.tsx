import { useCallback, useMemo } from "react";
import { GitPullRequest } from "lucide-react";
import type { InboxItem, InboxModel } from "../model/inbox-model.js";
import { useInboxApprovals } from "./inbox-approvals.js";
import type { InboxAction, StudioInboxHost } from "./StudioInbox.js";

/**
 * Inbox per-row actions (requests/sidebar-option-a.md "Inbox per-row actions"), shared by both hosts: the actions a row
 * offers from what the host can reach. Hosts hand adapters through StudioInboxHost; network stays in the host.
 * - Approve (WS-4): a pending approval on the row's terminal or agent; its summary replaces the subline.
 * - Open PR (fid-files-office PR facts): a Review row with an open PR, through the host's external-link opener.
 * A row with any of these also offers Open; a host's own `actionsFor` still wins when it returns actions.
 */

/** Only a GitHub pull request page leaves Studio (the PR facts contract already pins the shape). */
const PR_URL = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d{1,8}$/;

/** A Review row: an open PR on an item that does not need you. */
export function inboxReviewPrUrl(item: InboxItem): string | null {
  const url = item.pr?.state === "open" ? item.pr.url : undefined;
  return url && !item.failed && item.status !== "needs-you" && PR_URL.test(url) ? url : null;
}

export interface InboxRowActions {
  actionsFor: (item: InboxItem) => readonly InboxAction[];
  /** A row's subline in place of its context (a pending approval's summary); null keeps the context. */
  detailFor: (item: InboxItem) => string | null;
}

/** The rows that wait on the person: the ones whose approvals are worth loading. */
function waitingItems(model: InboxModel | null): readonly InboxItem[] {
  return model ? [...model.sections["needs-you"].items, ...model.sections.review.items] : [];
}

export function useInboxRowActions(host: StudioInboxHost | null, model: InboxModel | null): InboxRowActions {
  const hosted = host?.actionsFor;
  const openExternal = host?.openExternal;
  const onOpen = host?.onOpen;
  const items = useMemo(() => waitingItems(model), [model]);
  const approvals = useInboxApprovals(host?.approvals, items, host?.notify);
  const actionsFor = useCallback((item: InboxItem) => {
    const own = hosted?.(item) ?? [];
    if (own.length > 0) return own;
    const actions: InboxAction[] = [];
    const approve = approvals.actionFor(item);
    if (approve) actions.push(approve);
    const prUrl = openExternal ? inboxReviewPrUrl(item) : null;
    if (prUrl && openExternal) actions.push({ id: "open-pr", label: "Open PR", icon: GitPullRequest, run: () => openExternal(prUrl) });
    if (actions.length > 0 && !item.inert && onOpen) actions.push({ id: "open", label: "Open", run: () => onOpen(item) });
    return actions;
  }, [hosted, openExternal, onOpen, approvals]);
  return useMemo(() => ({ actionsFor, detailFor: approvals.detailFor }), [actionsFor, approvals.detailFor]);
}
