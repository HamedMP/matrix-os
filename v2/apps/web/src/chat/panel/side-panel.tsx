import type { Computer, ProjectId, SessionId } from "@mos/contracts";
import { IconButton } from "@mos/ui/components/icon-button";
import { PanelTabs, type PanelAddItem } from "@mos/ui/components/panel-tabs";
import { StateMessage } from "@mos/ui/components/state-message";
import {
  FileDiff,
  Files,
  GitPullRequest,
  Globe,
  Link2,
  Maximize2,
  MessagesSquare,
  Minimize2,
  PanelBottom,
  PanelRight,
  PanelsTopLeft,
  Smartphone,
  SquareTerminal,
  X,
} from "lucide-react";

import type { ChatFolder } from "../folder";
import { DiffPane } from "./diff-pane";
import { FilesPane } from "./files-pane";
import { SideChatPane } from "./side-chat-pane";
import {
  addPanelTab,
  closePanel,
  closePanelTab,
  PanelKind,
  selectPanelTab,
  setDock,
  toggleMaximized,
  usePanel,
  usePanelLayout,
  type PanelTab,
} from "./state";
import { chatWorkspaceKey, openChatTerminal, TerminalPane } from "./terminal-pane";
import { workspaceOf } from "../../terminal/store";

export type PanelChat = {
  readonly chatId: string;
  readonly title: string;
  readonly sessionId: SessionId | null;
  readonly projectId: ProjectId | null;
  readonly computer: Computer;
  readonly folder: ChatFolder;
};

const soon = { disabled: "Not built yet", badge: "Soon" } as const;

const addItems = (chat: PanelChat): PanelAddItem[] => [
  { id: "browser", icon: <Globe />, label: "Browser", shortcut: "B", ...soon },
  { id: "terminal", icon: <SquareTerminal />, label: "Terminal", shortcut: "T" },
  { id: "files", icon: <Files />, label: "Files", shortcut: "F" },
  { id: "diff", icon: <FileDiff />, label: "Diff", shortcut: "D" },
  { id: "pull-request", icon: <GitPullRequest />, label: "Pull request", shortcut: "P", ...soon },
  { id: "linked", icon: <Link2 />, label: "Linked items", shortcut: "L", ...soon },
  { id: "device", icon: <Smartphone />, label: "Device", shortcut: "M", ...soon },
  {
    id: "side-chat",
    icon: <MessagesSquare />,
    label: "Side chat",
    shortcut: "S",
    description: "Ask a side question while this chat keeps working",
    ...(chat.sessionId ? {} : { disabled: "Side chats start after the first message." }),
  },
];

const icons = {
  terminal: <SquareTerminal />,
  files: <Files />,
  diff: <FileDiff />,
  "side-chat": <MessagesSquare />,
} as const;

const labels = { terminal: "Terminal", files: "Files", diff: "Diff", "side-chat": "Side chat" } as const;

const PanelBody = ({ chat, tab }: { chat: PanelChat; tab: PanelTab }) => {
  switch (tab.kind) {
    case "terminal":
      return <TerminalPane chatId={chat.chatId} computer={chat.computer} folder={chat.folder} />;
    case "files":
      return <FilesPane chatId={chat.chatId} tab={tab} folder={chat.folder} />;
    case "diff":
      return <DiffPane folder={chat.folder} />;
    case "side-chat":
      return <SideChatPane chat={chat} tab={tab} />;
  }
};

export const SidePanel = ({ chat }: { chat: PanelChat }) => {
  const panel = usePanel(chat.chatId);
  const layout = usePanelLayout();
  const active = panel.tabs.find((tab) => tab.id === panel.active) ?? panel.tabs[0];
  const items = addItems(chat);
  const add = (id: string) => {
    const kind = PanelKind.safeParse(id);
    if (!kind.success) return;
    if (kind.data === "terminal" && workspaceOf(chatWorkspaceKey(chat.chatId)).tabs.length === 0)
      openChatTerminal(chat.chatId, chat.folder);
    addPanelTab(chat.chatId, kind.data);
  };
  return (
    <aside aria-label="Side panel" className="flex size-full min-h-0 flex-col bg-background">
      <PanelTabs
        label="Side panel"
        tabs={panel.tabs.map((tab) => ({ id: tab.id, icon: icons[tab.kind], label: tab.title ?? labels[tab.kind] }))}
        activeId={active?.id ?? null}
        onSelect={(id) => selectPanelTab(chat.chatId, id)}
        onClose={(id) => closePanelTab(chat.chatId, id)}
        addItems={items}
        onAdd={add}
        actions={
          <>
            <IconButton
              size="sm"
              label={panel.maximized ? "Restore panel size ⌘⌥E" : "Maximize panel ⌘⌥E"}
              icon={panel.maximized ? <Minimize2 /> : <Maximize2 />}
              active={panel.maximized}
              onClick={() => toggleMaximized(chat.chatId)}
            />
            <IconButton
              size="sm"
              label="Dock to the bottom"
              icon={<PanelBottom />}
              active={layout.dock === "bottom"}
              onClick={() => setDock("bottom")}
            />
            <IconButton
              size="sm"
              label="Dock to the right"
              icon={<PanelRight />}
              active={layout.dock === "right"}
              onClick={() => setDock("right")}
            />
            <IconButton size="sm" label="Close panel ⌘⌥B" icon={<X />} onClick={() => closePanel(chat.chatId)} />
          </>
        }
      />
      <div className="min-h-0 flex-1">
        {active ? (
          <PanelBody key={active.id} chat={chat} tab={active} />
        ) : (
          <div className="grid size-full place-items-center">
            <StateMessage
              icon={<PanelsTopLeft />}
              title="Nothing in the panel"
              body="Press + to open a terminal, files, this chat's diff or a side chat."
            />
          </div>
        )}
      </div>
    </aside>
  );
};
