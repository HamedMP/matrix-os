import { ChatError, runningTurn } from "@mos/client/chat";
import type { Selection, SessionId, Turn } from "@mos/contracts";
import { ThinkingLine } from "@mos/ui/components/chat-message";
import { toast } from "@mos/ui/lib/toast";
import { useEffect, useLayoutEffect, useRef } from "react";

import { setViewedSession } from "../notifications/notify";
import { ChatHeader } from "./chat-header";
import { ChatInput } from "./composer";
import { chats, useChatState } from "./live";
import { modelName, useHarnesses } from "./selection";
import { deriveTurns } from "./timeline";
import { TurnBlock } from "./turn-view";
import type { ChatTab } from "./tabs";

const report = (title: string) => (error: unknown) => {
  if (!(error instanceof ChatError)) throw error;
  toast({ title, body: error.message, tone: "failed" });
};

const useStickToBottom = () => {
  const ref = useRef<HTMLDivElement>(null);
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
  }, []);
  const onScroll = () => {
    const element = ref.current;
    if (element) pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
  };
  return { ref, content, onScroll };
};

export const ChatView = ({ tab, sessionId }: { tab: ChatTab; sessionId: SessionId }) => {
  const state = useChatState(sessionId);
  const list = useHarnesses();
  const harnesses = list.kind === "ready" ? list.harnesses : [];
  const views = deriveTurns(state);
  const running = runningTurn(state);
  const latest = state.turns.at(-1);
  const scroll = useStickToBottom();

  useEffect(() => {
    setViewedSession(sessionId);
    return () => setViewedSession(null);
  }, [sessionId]);

  useEffect(() => {
    const jump = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.code !== "KeyJ") return;
      const card = scroll.ref.current?.querySelector<HTMLElement>("[data-approval]");
      if (!card) return;
      event.preventDefault();
      card.scrollIntoView({ block: "nearest" });
      card.focus();
    };
    window.addEventListener("keydown", jump);
    return () => window.removeEventListener("keydown", jump);
  }, [scroll.ref]);

  const send = async (text: string, selection: Selection) => {
    try {
      await chats.sendMessage({ sessionId, text, selection, clientRequestId: crypto.randomUUID() });
      return true;
    } catch (error) {
      report("Could not send the message")(error);
      return false;
    }
  };
  const stop = () => {
    if (running) chats.stopTurn({ sessionId, turnId: running.id }).catch(report("Could not stop the turn"));
  };
  const retry = (turn: Turn) => () =>
    void chats
      .retryTurn({ sessionId, turnId: turn.id, selection: turn.selection })
      .catch(report("Could not retry the turn"));

  return (
    <section aria-label={tab.title} className="flex size-full min-h-0 flex-col">
      <ChatHeader tab={tab} />
      <div ref={scroll.ref} onScroll={scroll.onScroll} className="min-h-0 flex-1 overflow-y-auto">
        <div ref={scroll.content} className="mx-auto flex w-full max-w-180 flex-col gap-7 px-6 pt-4 pb-8">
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
      <div className="mx-auto w-full max-w-180 shrink-0 px-6 pb-4">
        <ChatInput
          tabId={tab.id}
          locked={latest?.selection ?? null}
          busy={running !== undefined}
          onSend={send}
          onStop={stop}
        />
      </div>
    </section>
  );
};
