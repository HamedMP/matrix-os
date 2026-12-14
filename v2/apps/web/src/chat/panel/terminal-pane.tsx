import type { Computer } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { StateMessage } from "@mos/ui/components/state-message";
import { SquareTerminal } from "lucide-react";

import { openTab, useWorkspace } from "../../terminal/store";
import { TerminalWorkspace } from "../../terminal/workspace";
import type { ChatFolder } from "../folder";

export const chatWorkspaceKey = (chatId: string) => `chat-${chatId}`;

const startIn = (folder: ChatFolder) => (folder.path?.startsWith("/") ? folder.path : null);

export const openChatTerminal = (chatId: string, folder: ChatFolder) =>
  openTab(chatWorkspaceKey(chatId), {
    id: `pane-${crypto.randomUUID()}`,
    sessionId: null,
    title: "",
    cwd: startIn(folder),
  });

type TerminalPaneProps = { readonly chatId: string; readonly computer: Computer; readonly folder: ChatFolder };

export const TerminalPane = ({ chatId, computer, folder }: TerminalPaneProps) => {
  const key = chatWorkspaceKey(chatId);
  const workspace = useWorkspace(key);
  if (workspace.tabs.length > 0) return <TerminalWorkspace workspaceKey={key} computer={computer} />;
  return (
    <div className="grid size-full place-items-center">
      <StateMessage
        icon={<SquareTerminal />}
        title="No terminal for this chat"
        body={`${folder.title} on ${computer.name}. It keeps running when you close the panel.`}
        action={
          <Button variant="primary" size="md" onClick={() => openChatTerminal(chatId, folder)}>
            New terminal
          </Button>
        }
      />
    </div>
  );
};
