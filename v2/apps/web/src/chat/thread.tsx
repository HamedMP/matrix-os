import { followUp } from "./workspace";
import { ChatError, runningTurn } from "@mos/client/chat";
import type { SessionId, Turn } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { ThinkingLine } from "@mos/ui/components/chat-message";
import { ComposerNotice } from "@mos/ui/components/composer-notice";
import { toast } from "@mos/ui/lib/toast";
import { cn } from "@mos/ui/lib/utils";
import { useLayoutEffect, useRef, useSyncExternalStore, type ReactNode, type RefObject } from "react";

import { ChatInput, type SendInput } from "./composer";
import type { ChatFolder } from "./folder";
import { chats, images, useChatState } from "./live";
import { enqueue, pauseQueue, QueuedMessages, useFollowUps } from "./queue-view";
import { modelName, useHarnesses } from "./selection";
import { deriveTurns, type Notice, type TurnView } from "./timeline";
import { TurnBlock } from "./turn-view";

export const report = (title: string) => (error: unknown) => {
  if (!(error instanceof ChatError)) throw error;
  toast({ title, body: error.message, tone: "failed" });
};

const dismissed = new Set<string>();
const dismissListeners = new Set<() => void>();
let dismissVersion = 0;
const dismiss = (server: string) => {
  dismissed.add(server);
  dismissVersion++;
  for (const listener of dismissListeners) listener();
};
const useDismissVersion = () =>
  useSyncExternalStore(
    (listener) => {
      dismissListeners.add(listener);
      return () => dismissListeners.delete(listener);
    },
    () => dismissVersion,
  );

const latestNotice = (views: readonly TurnView[]): Notice | undefined =>
  views.flatMap((view) => view.notices).findLast((notice) => !dismissed.has(notice.server ?? notice.title));

export const useStickToBottom = (external?: RefObject<HTMLDivElement | null>) => {
  const own = useRef<HTMLDivElement>(null);
  const ref = external ?? own;
  const content = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  useLayoutEffect(() => {
    const element = ref.current;
    const inner = content.current;
    if (!element || !inner) return;
    const follow = () => {
      if (pinned.current) element.scrollTop = element.scrollHeight;
    };
    follow();
    const observer = new ResizeObserver(follow);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [ref]);
  const onScroll = () => {
    const element = ref.current;
    if (element) pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
  };
  return { ref, content, onScroll };
};

type ChatThreadProps = {
  readonly sessionId: SessionId;
  readonly draftKey: string;
  readonly folder: ChatFolder;
  readonly lead?: ReactNode;
  readonly compact?: boolean;
  readonly onSideChat?: (text: string) => void;
  readonly onOpenTerminal?: () => void;
  readonly scrollRef?: RefObject<HTMLDivElement | null>;
};

export const ChatThread = (props: ChatThreadProps) => {
  const { sessionId, draftKey, folder, lead, compact = false, onSideChat, onOpenTerminal } = props;
  const state = useChatState(sessionId);
  const list = useHarnesses(folder.computerId);
  useDismissVersion();
  const harnesses = list.kind === "ready" ? list.harnesses : [];
  const views = deriveTurns(state);
  const running = runningTurn(state);
  const queued = useFollowUps(sessionId);
  const latest = state.turns.at(-1);
  const scroll = useStickToBottom(props.scrollRef);
  const notice = latestNotice(views);
  const width = compact ? "px-4" : "mx-auto max-w-180 px-6";

  const send = async ({ text, selection, attachments }: SendInput) => {
    try {
      if (!compact && (running || queued.items.length)) {
        if (!window.matrixDesktop) return enqueue(sessionId, { text, selection, attachments });
        await images.send(
          folder.computerId,
          attachments.map((image) => image.id),
          (ids) =>
            followUp(folder.computerId, {
              action: "add",
              sessionId,
              text,
              selection,
              attachments: ids,
              clientRequestId: crypto.randomUUID(),
            }),
        );
        return true;
      }
      await chats.sendMessage({
        sessionId,
        text,
        selection,
        attachments: attachments.map((attachment) => attachment.id),
        clientRequestId: crypto.randomUUID(),
      });
      return true;
    } catch (error) {
      report("Could not send the message")(error);
      return false;
    }
  };
  const stop = () => {
    if (!window.matrixDesktop) pauseQueue(sessionId);
    if (running) chats.stopTurn({ sessionId, turnId: running.id }).catch(report("Could not stop the turn"));
  };
  const steer = async (text: string) => {
    if (!running) return false;
    try {
      await followUp(folder.computerId, { action: "steer", sessionId, turnId: running.id, text });
      return true;
    } catch (error) {
      report("Could not steer this turn")(error);
      return false;
    }
  };
  const retry = (turn: Turn) => () =>
    void chats
      .retryTurn({ sessionId, turnId: turn.id, selection: turn.selection })
      .catch(report("Could not retry the turn"));

  return (
    <>
      <div ref={scroll.ref} onScroll={scroll.onScroll} className="min-h-0 flex-1 overflow-y-auto">
        <div ref={scroll.content} className={cn("flex w-full flex-col gap-7 pt-4 pb-8", width)}>
          {lead}
          {!state.synced && views.length === 0 ? <ThinkingLine label="Opening chat…" /> : null}
          {views.map((view) => (
            <TurnBlock
              key={view.turn.id}
              view={view}
              harness={view.turn.selection.harness}
              model={modelName(harnesses, view.turn.selection)}
              onRetry={view.turn.id === latest?.id && view.failure?.retryable ? retry(view.turn) : undefined}
            />
          ))}
        </div>
      </div>
      <div className={cn("w-full shrink-0 pb-4", width)}>
        {compact ? null : <QueuedMessages key={sessionId} id={sessionId} />}
        <ChatInput
          {...(running?.status === "running" &&
          window.matrixDesktop &&
          harnesses.find((h) => h.harness === running.selection.harness)?.capabilities.steer
            ? { onSteer: steer }
            : {})}
          queue={!compact && (!!running || queued.items.length > 0)}
          draftKey={draftKey}
          locked={latest?.selection ?? null}
          busy={running !== undefined}
          folder={folder}
          compact={compact}
          onSend={send}
          onStop={stop}
          {...(onSideChat ? { onSideChat } : {})}
          notice={
            notice ? (
              <ComposerNotice
                onDismiss={() => dismiss(notice.server ?? notice.title)}
                actions={
                  onOpenTerminal && notice.server ? (
                    <Button variant="ghost" size="sm" onClick={onOpenTerminal}>
                      Sign in
                    </Button>
                  ) : null
                }
              >
                <span className="font-medium">{/[.!?]$/.test(notice.title) ? notice.title : `${notice.title}.`}</span>
                {notice.message ? <span className="text-muted-foreground"> {notice.message}</span> : null}
              </ComposerNotice>
            ) : null
          }
        />
      </div>
    </>
  );
};
