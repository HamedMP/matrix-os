import { useCallback } from "react";
import { GitPullRequest } from "lucide-react";
import type { InboxItem } from "../model/inbox-model.js";
import type { InboxAction, StudioInboxHost } from "./StudioInbox.js";

/**
 * Inbox per-row actions (requests/sidebar-option-a.md "Inbox per-row actions"), shared by both hosts: the actions a row
 * offers from what the host can reach. Hosts hand adapters through StudioInboxHost; network stays in the host.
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

export function useInboxRowActions(host: StudioInboxHost | null): (item: InboxItem) => readonly InboxAction[] {
  const hosted = host?.actionsFor;
  const openExternal = host?.openExternal;
  const onOpen = host?.onOpen;
  return useCallback((item: InboxItem) => {
    const own = hosted?.(item) ?? [];
    if (own.length > 0) return own;
    const actions: InboxAction[] = [];
    const prUrl = openExternal ? inboxReviewPrUrl(item) : null;
    if (prUrl && openExternal) actions.push({ id: "open-pr", label: "Open PR", icon: GitPullRequest, run: () => openExternal(prUrl) });
    if (actions.length > 0 && !item.inert && onOpen) actions.push({ id: "open", label: "Open", run: () => onOpen(item) });
    return actions;
  }, [hosted, openExternal, onOpen]);
}
