import { sessionStatus, type SessionSummaryLike } from "../model/current-computer.js";
import { terminalFolderNow } from "../model/sidebar-live-folder.js";
import { AGENT_MARKS, type AgentMarkKind } from "../primitives/primitive-model.js";
import type { FolderLiveItem } from "./FolderPage.js";

/** Whether `child` is `folder` or inside it (home-relative; "" is home, which holds everything). */
export function isInsideFolder(child: string, folder: string): boolean {
  return folder === "" || child === folder || child.startsWith(`${folder}/`);
}

function agentMark(agent: string | undefined): AgentMarkKind | undefined {
  return (AGENT_MARKS as readonly string[]).includes(agent ?? "") ? agent as AgentMarkKind : undefined;
}

/**
 * "Live in this folder" (Figma 99.1) on both hosts: running terminals and agents whose folder, by the sidebar's rule
 * (`terminalFolderNow`: live folder bound to the incarnation, else the launch folder), is `folder` or inside it.
 * Chats have no folder until the folder has project metadata, so they are not listed yet. Pure.
 */
export function folderLiveItems(sessions: readonly (SessionSummaryLike & { process?: string | null })[], folder: string): FolderLiveItem[] {
  const items: FolderLiveItem[] = [];
  for (const session of sessions) {
    if (session.status === "exited") continue;
    const at = terminalFolderNow(session);
    if (at === null || !isInsideFolder(at, folder)) continue;
    const title = session.title ?? session.name;
    if (session.agent) {
      const mark = agentMark(session.agent);
      items.push({ id: session.name, kind: "agent", ...(mark ? { agent: mark } : {}), title, detail: `agent · ${session.agent}`, status: sessionStatus(session) });
    } else {
      items.push({ id: session.name, kind: "terminal", title, detail: session.process ? `terminal · ${session.process}` : "terminal", status: sessionStatus(session) });
    }
  }
  return items;
}
