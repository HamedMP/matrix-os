import { toast } from "@mos/ui/lib/toast";
import type { useRouter } from "@tanstack/react-router";

import { openChatSession } from "../chat/open";
import { openLiveSession, openChildPane } from "../computers/open-live";
import { computersPort } from "../computers/use-computers";
import { workspaceKeyOf } from "../terminal/actions";
import { openSessionTab } from "../terminal/session-tabs";
import { focusPane, openTab, workspaceOf } from "../terminal/store";
import type { LiveItem } from "./live";

type Router = ReturnType<typeof useRouter>;

/** Opens an item: its tab if it has one, otherwise attaches the running session. */
export const openItem = (router: Router, item: LiveItem) => {
  if (item.tab) return openSessionTab(router, item.tab);
  const child = item.sessionIds[0];
  if (item.kind !== "chat" && item.parentId && item.childKind && child && !child.startsWith("ses_live-"))
    return openChildPane(router, item.computerId, child, item.title);
  if (item.localTerminal) {
    const id = item.sessionIds[0];
    if (!id) return;
    const key = workspaceKeyOf(item.computerId);
    const workspace = workspaceOf(key);
    const pane = Object.values(workspace.panes).find((candidate) => candidate.sessionId === id);
    if (pane) focusPane(key, pane.id);
    else if (workspace.tabs.length < 32)
      openTab(key, { id: `pane-${crypto.randomUUID()}`, sessionId: id, title: item.title, cwd: item.cwd });
    else {
      toast({ title: "Close a terminal tab before opening another", tone: "failed" });
      return;
    }
    void router.navigate({ to: "/computers/$computerId", params: { computerId: item.computerId } });
    return;
  }
  const session = item.session;
  if (!session) return;
  if (session.kind === "chat" && openChatSession(router, session.id)) return;
  if (!openLiveSession(router, computersPort().snapshot(), session))
    toast({
      title: "This session is unavailable",
      tone: "failed",
      action: { label: "Retry", onSelect: () => openItem(router, item) },
    });
};
