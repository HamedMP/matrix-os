import { ChatError } from "@mos/client/chat";
import type { Selection } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { toast } from "@mos/ui/lib/toast";
import { BookOpen, GitPullRequest, Wrench } from "lucide-react";
import { useState } from "react";

import { useWorld } from "../world";
import { ChatHeader } from "./chat-header";
import { ChatInput } from "./composer";
import { chats } from "./live";
import { setDraft, startedChat, type ChatTab } from "./tabs";

const starters = [
  { icon: <Wrench />, text: "Fix failing tests" },
  { icon: <BookOpen />, text: "Explain this repo" },
  { icon: <GitPullRequest />, text: "Review my last PR" },
];

const titleOf = (text: string) =>
  Array.from(text.trim().split("\n")[0] ?? "Chat")
    .slice(0, 60)
    .join("") || "Chat";

export const NewChat = ({ tab }: { tab: ChatTab }) => {
  const world = useWorld();
  const [seed, setSeed] = useState(0);
  const project = world.projects.find((candidate) => candidate.id === tab.projectId);
  const computer = world.computers.find((candidate) => candidate.id === tab.computerId);

  const start = async (text: string, selection: Selection) => {
    if (!computer) return false;
    try {
      const started = await chats.startChat({
        computerId: computer.id,
        projectId: project?.id ?? null,
        selection,
        text,
        clientRequestId: `start-${tab.id}`,
      });
      setDraft(tab.id, "");
      startedChat(tab.id, started.sessionId, titleOf(text), selection.harness);
      return true;
    } catch (error) {
      if (!(error instanceof ChatError)) throw error;
      toast({ title: "Could not start the chat", body: error.message, tone: "failed" });
      return false;
    }
  };

  const fill = (text: string) => {
    setDraft(tab.id, text);
    setSeed(seed + 1);
  };

  return (
    <section aria-label="New chat" className="flex size-full min-h-0 flex-col">
      <ChatHeader tab={tab} />
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 pb-24">
        <div className="flex w-full max-w-180 flex-col items-center gap-3">
          <h2 className="pb-3 text-center text-metric text-balance">
            {project ? `What should we build in ${project.name}?` : "What should we build?"}
          </h2>
          <ChatInput key={seed} tabId={tab.id} locked={null} busy={false} onSend={start} />
          <div className="flex flex-wrap justify-center gap-2 pt-1">
            {starters.map((starter) => (
              <Button key={starter.text} onClick={() => fill(starter.text)}>
                {starter.icon}
                {starter.text}
              </Button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
};
