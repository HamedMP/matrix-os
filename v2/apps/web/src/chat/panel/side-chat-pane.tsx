import { AlertDialog } from "@mos/ui/components/alert-dialog";
import { Button } from "@mos/ui/components/button";
import { IconButton } from "@mos/ui/components/icon-button";
import { Tooltip } from "@mos/ui/components/tooltip";
import { Trash2, X } from "lucide-react";
import { useState } from "react";

import { ChatInput, type SendInput } from "../composer";
import { chats, useChatState } from "../live";
import { appendToDraft } from "../tabs";
import { ChatThread, report } from "../thread";
import { deriveTurns } from "../timeline";
import type { PanelChat } from "./side-panel";
import { closePanelTab, updatePanelTab, type PanelTab } from "./state";

const titleOf = (text: string) =>
  Array.from(text.trim().split("\n")[0] ?? "")
    .slice(0, 60)
    .join("") || "Side chat";

const ContextFrom = ({ title }: { title: string }) => (
  <div className="flex items-center gap-2 text-caption text-muted-foreground">
    <span className="h-px flex-1 bg-border" />
    <span className="min-w-0 truncate">Context from · {title}</span>
    <span className="h-px flex-1 bg-border" />
  </div>
);

const quote = (title: string, answer: string) =>
  `From the side chat “${title}”:\n\n${answer
    .trim()
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")}`;

export const SideChatPane = ({ chat, tab }: { chat: PanelChat; tab: PanelTab }) => {
  const parent = useChatState(chat.sessionId);
  const side = useChatState(tab.sessionId);
  const [confirming, setConfirming] = useState(false);
  const title = tab.title ?? "Side chat";
  const answer = deriveTurns(side)
    .flatMap((view) => (view.answer ? [view.answer.text] : []))
    .at(-1);
  const draftKey = `side-${tab.id}`;
  const lead = <ContextFrom title={chat.title} />;

  const start = async ({ text, selection, attachments }: SendInput) => {
    if (!chat.sessionId) return false;
    try {
      const started = await chats.startChat({
        computerId: chat.computer.id,
        projectId: chat.projectId,
        selection,
        text,
        attachments: attachments.map((attachment) => attachment.id),
        cwd: parent.session?.cwd ?? chat.folder.path,
        forkFrom: chat.sessionId,
        clientRequestId: `side-${tab.id}`,
      });
      updatePanelTab(chat.chatId, tab.id, { sessionId: started.sessionId, title: titleOf(text) });
      return true;
    } catch (error) {
      report("Could not start the side chat")(error);
      return false;
    }
  };

  return (
    <div className="flex size-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border pr-1.5 pl-3">
        <h2 className="min-w-0 flex-1 truncate text-small font-medium">{title}</h2>
        <Tooltip
          label={
            answer ? "Adds the side chat's last answer to the main chat's message" : "Available after the first answer"
          }
        >
          <Button
            variant="ghost"
            size="sm"
            aria-disabled={!answer}
            onClick={() => {
              if (answer) appendToDraft(chat.chatId, quote(title, answer));
            }}
          >
            Add to chat
          </Button>
        </Tooltip>
        <IconButton size="sm" label="Discard side chat" icon={<Trash2 />} onClick={() => setConfirming(true)} />
        <IconButton size="sm" label="Close side chat" icon={<X />} onClick={() => closePanelTab(chat.chatId, tab.id)} />
      </div>
      {tab.sessionId ? (
        <ChatThread sessionId={tab.sessionId} draftKey={draftKey} folder={chat.folder} lead={lead} compact />
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="flex flex-col gap-3 px-4 pt-4">
              {lead}
              <p className="text-small text-muted-foreground">
                Ask a side question. It starts from this chat's conversation and leaves the main chat as it is.
              </p>
            </div>
          </div>
          <div className="w-full shrink-0 px-4 pb-4">
            <ChatInput
              draftKey={draftKey}
              locked={parent.turns.at(-1)?.selection ?? null}
              busy={false}
              folder={chat.folder}
              compact
              onSend={start}
            />
          </div>
        </>
      )}
      <AlertDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Discard ${title}?`}
        description="The side chat closes and its conversation is no longer shown. The main chat stays as it is."
        confirmLabel="Discard side chat"
        onConfirm={() => closePanelTab(chat.chatId, tab.id)}
      />
    </div>
  );
};
