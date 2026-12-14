import { toast } from "@mos/ui/lib/toast";

import { openNewAppChat } from "../apps/open-app-chat";
import { appById, type AppProps, type MatrixApp } from "../apps/registry";
import { ChatView } from "../chat/chat-view";
import { NewChat } from "../chat/new-chat";
import { thisComputer } from "../chat/open";
import { newChatTab, useChatTabs } from "../chat/tabs";
import { useWorld } from "../world";
import chatImage from "./chat.png";
import { maxWindows, openApp, useWindows } from "./windows";

const DesktopChat = ({ windowId }: AppProps) => {
  const { windows } = useWindows();
  const id = windows.find((record) => record.id === windowId)?.chatId;
  const tab = useChatTabs().find((candidate) => candidate.id === id);
  if (!tab || !tab.open) return <p className="p-5 text-muted-foreground">This chat is closed.</p>;
  return tab.sessionId ? <ChatView tab={tab} sessionId={tab.sessionId} /> : <NewChat tab={tab} />;
};

const chat: MatrixApp = {
  id: "chat",
  name: "Chat",
  icon: <img alt="" src={chatImage} draggable={false} className="block size-full object-contain select-none" />,
  component: DesktopChat,
  size: { width: 900, height: 620 },
  instances: "many",
};

export const desktopAppById = (id: string) => (id === chat.id ? chat : appById(id));

export const desktopApps = (registered: readonly MatrixApp[]) => {
  const preferred = ["terminal", "files", "notes", "settings", "computers"];
  const builtIn = preferred.flatMap((id) => registered.filter((app) => app.id === id));
  return [chat, ...builtIn, ...registered.filter((app) => !preferred.includes(app.id) && app.id !== chat.id)];
};

export const useDesktopChat = () => {
  const computer = thisComputer(useWorld());
  const { windows } = useWindows();
  return (forApp = false) => {
    if (!computer || windows.length >= maxWindows) {
      toast({
        title: "Could not open a new chat",
        body: computer ? "Close a desktop window and try again." : "Choose a computer first.",
        tone: "failed",
      });
      return false;
    }
    if (forApp) return openNewAppChat(computer.id, (tabId) => openApp(chat, tabId));
    const tab = newChatTab({ computerId: computer.id, projectId: null, spaceId: null });
    if (!tab) {
      toast({ title: "Too many open chats", body: "Archive a chat before starting another.", tone: "info" });
      return false;
    }
    return openApp(chat, tab.id);
  };
};
