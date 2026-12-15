import type { Computer } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { StateMessage } from "@mos/ui/components/state-message";
import { SquareTerminal } from "lucide-react";

import { openTab, useWorkspace } from "../../terminal/store";
import { TerminalWorkspace } from "../../terminal/workspace";
import type { ChatFolder } from "../folder";

import { workspace as requestWorkspace } from "../workspace";
import { toast } from "@mos/ui/lib/toast";

// The terminal store rejects the entire saved layout if one key exceeds 80 characters.
// Preserve existing local workspaces and keep a draft's remote terminals separate.
export const chatWorkspaceKey = (chatId: string, folder: ChatFolder) => {
  if (folder.computerId === "cmp_this") return `chat-${chatId}`;
  let hash = 2166136261;
  for (const char of folder.computerId) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return `chat-${chatId}-${(hash >>> 0).toString(36)}`;
};

export const openChatTerminal = async (chatId: string, folder: ChatFolder) => {
  try {
    const cwd =
      folder.path?.startsWith("~") && window.matrixDesktop
        ? (await requestWorkspace(folder.computerId, { action: "resolve", cwd: folder.path })).cwd
        : folder.path;
    openTab(chatWorkspaceKey(chatId, folder), {
      id: `pane-${crypto.randomUUID()}`,
      sessionId: null,
      title: "",
      cwd,
    });
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    toast({
      title: "Could not open the terminal",
      body: "Check the chat folder on the selected computer.",
      tone: "failed",
    });
  }
};

type TerminalPaneProps = { readonly chatId: string; readonly computer: Computer; readonly folder: ChatFolder };

export const TerminalPane = ({ chatId, computer, folder }: TerminalPaneProps) => {
  const key = chatWorkspaceKey(chatId, folder);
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
