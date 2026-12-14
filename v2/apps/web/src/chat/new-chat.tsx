import { ChatError } from "@mos/client/chat";
import { Button } from "@mos/ui/components/button";
import { toast } from "@mos/ui/lib/toast";
import { BookOpen, GitPullRequest, Wrench } from "lucide-react";

import { useWorld } from "../world";
import { ChatHeader } from "./chat-header";
import { ChatInput, type SendInput } from "./composer";
import { folderForPlace } from "./folder";
import { chats } from "./live";
import { thisComputer } from "./open";
import { PanelToggle, usePanelKeys } from "./panel/controls";
import { SidePanel } from "./panel/side-panel";
import { ChatSplit } from "./panel/split";
import { setDraft, startedChat, type ChatTab } from "./tabs";

const starters = [
  { icon: <Wrench />, text: "Fix failing tests" },
  { icon: <BookOpen />, text: "Explain this repo" },
  { icon: <GitPullRequest />, text: "Review my last PR" },
];

const titleOf = (text: string) =>
  Array.from(text.trim().split("\n")[0] ?? "")
    .slice(0, 60)
    .join("") || "Image";

export const NewChat = ({ tab }: { tab: ChatTab }) => {
  const world = useWorld();
  const project = world.projects.find((candidate) => candidate.id === tab.projectId);
  const computer = world.computers.find((candidate) => candidate.id === tab.computerId);
  const folder = folderForPlace(world, tab);
  usePanelKeys(tab.id);

  const start = async ({ text, selection, attachments }: SendInput) => {
    if (!computer) return false;
    try {
      const started = await chats.startChat({
        computerId: computer.id,
        projectId: project?.id ?? null,
        selection,
        text,
        attachments: attachments.map((attachment) => attachment.id),
        cwd: folder.path,
        forkFrom: null,
        clientRequestId: `start-${tab.id}`,
      });
      startedChat(tab.id, started.sessionId, titleOf(text), selection.harness);
      return true;
    } catch (error) {
      if (!(error instanceof ChatError)) throw error;
      toast({ title: "Could not start the chat", body: error.message, tone: "failed" });
      return false;
    }
  };

  const panelComputer = computer ?? thisComputer(world);
  return (
    <section aria-label="New chat" className="flex size-full min-h-0 flex-col">
      <ChatHeader tab={tab} trailing={<PanelToggle chatId={tab.id} />} />
      <ChatSplit
        chatId={tab.id}
        main={
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 pb-24">
            <div className="flex w-full max-w-180 flex-col items-center gap-3">
              <h2 className="pb-4 text-center text-hero text-balance">
                {project ? `What should we build in ${project.name}?` : "What should we build?"}
              </h2>
              <ChatInput draftKey={tab.id} locked={null} busy={false} folder={folder} onSend={start} />
              <div className="flex flex-wrap justify-center gap-2 pt-1">
                {starters.map((starter) => (
                  <Button key={starter.text} onClick={() => setDraft(tab.id, starter.text)}>
                    {starter.icon}
                    {starter.text}
                  </Button>
                ))}
              </div>
            </div>
          </div>
        }
        panel={
          panelComputer ? (
            <SidePanel
              chat={{
                chatId: tab.id,
                title: tab.title,
                sessionId: null,
                projectId: tab.projectId,
                computer: panelComputer,
                folder,
              }}
            />
          ) : null
        }
      />
    </section>
  );
};
