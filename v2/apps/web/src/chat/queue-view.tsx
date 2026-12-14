import { runningTurn } from "@mos/client/chat";
import type { SessionId } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";

import { toast } from "@mos/ui/lib/toast";
import { useEffect, useState, useSyncExternalStore } from "react";

import type { SendInput } from "./composer";
import { chatState, chats, useChatState } from "./live";
import { FollowUpQueue, type FollowUps } from "./queue";
import { tabOfSession, useChatTabs } from "./tabs";

const storageKey = "mos.chat-queue";
const queue = new FollowUpQueue({
  read: () => window.sessionStorage.getItem(storageKey),
  write: (value) => window.sessionStorage.setItem(storageKey, value),
});

const full = () =>
  toast({ title: "Could not save this message", body: "Make room in the queue and try again.", tone: "failed" });

export const enqueue = (sessionId: SessionId, input: SendInput) => {
  const saved = queue.add({
    sessionId,
    text: input.text,
    selection: input.selection,
    attachments: input.attachments.map((image) => image.id),
    clientRequestId: crypto.randomUUID(),
  });
  if (!saved) full();
  return saved;
};

export const pauseQueue = (id: SessionId) => queue.pause(id, "Paused");

const Dispatch = ({ id, entry }: { id: SessionId; entry: FollowUps }) => {
  const state = useChatState(id);
  const tabs = useChatTabs();
  const open = tabs.some((tab) => tab.sessionId === id && tab.open);
  useEffect(() => {
    if (!open) queue.pause(id, "Paused on archive");
    else if (!entry.paused && !entry.sending) void queue.advance(id, state, chats);
  }, [id, entry, open, state]);
  return null;
};

export const DispatchQueues = () => {
  const entries = useSyncExternalStore(queue.subscribe, queue.snapshot);
  return (
    <>
      {[...entries].map(([id, entry]) => (
        <Dispatch id={id} entry={entry} key={id} />
      ))}
    </>
  );
};

export const useFollowUps = (id: SessionId) => useSyncExternalStore(queue.subscribe, () => queue.get(id));

export const QueuedMessages = ({ id }: { id: SessionId }) => {
  const current = useFollowUps(id);
  const [change, setChange] = useState<{ key: string; text: string; remove: boolean } | null>(null);
  const state = useChatState(id);
  if (!current.items.length) return null;
  const resume = () => {
    if (tabOfSession(id)?.open) void queue.advance(id, chatState(id), chats, true);
  };
  return (
    <section
      aria-label="Queued messages"
      className="mb-2 flex max-h-48 flex-col gap-1 overflow-y-auto rounded-lg border border-border px-3 py-2 text-small"
    >
      <div className="flex items-center justify-between gap-1">
        <span role="status">
          {current.sending ? "Sending…" : (current.paused ?? "Queued")} · {current.items.length}
        </span>
        {current.paused ? (
          <Button disabled={!state.synced || !!runningTurn(state) || current.sending || !!change} onClick={resume}>
            Resume ↵
          </Button>
        ) : null}
      </div>
      {current.items.map((item) => {
        const key = item.clientRequestId;
        const label = item.text || "Image message";
        const save = () => {
          if (!change) return;
          if (!queue.change(item, change.remove ? null : change.text.trim())) full();
          else setChange(null);
        };
        return (
          <div key={key} className="flex min-w-0 flex-col gap-1">
            {change?.key === key ? (
              <>
                {change.remove ? (
                  <p className="truncate">Remove “{label}” from the queue?</p>
                ) : (
                  <textarea
                    className="min-h-16 w-full rounded-md border border-input p-2 text-body"
                    autoFocus
                    aria-label="Edit queued message"
                    value={change.text}
                    maxLength={128000}
                    onChange={(event) => setChange({ ...change, text: event.target.value })}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") setChange(null);
                      if (
                        event.key === "Enter" &&
                        !event.shiftKey &&
                        !event.nativeEvent.isComposing &&
                        (change.text.trim() || item.attachments.length)
                      )
                        save();
                    }}
                  />
                )}
                <div
                  className="flex gap-1"
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setChange(null);
                    if (change.remove && event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                      event.preventDefault();
                      save();
                    }
                  }}
                >
                  <Button autoFocus={change.remove} variant="ghost" onClick={() => setChange(null)}>
                    Cancel Esc
                  </Button>
                  <Button disabled={!change.remove && !change.text.trim() && !item.attachments.length} onClick={save}>
                    {change.remove ? <span className="text-destructive">Remove ⌘↵</span> : "Save ↵"}
                  </Button>
                </div>
              </>
            ) : (
              <div className="flex items-center gap-1">
                <span className="min-w-0 flex-1 truncate" title={label}>
                  {label}
                </span>
                {item.attachments.length ? <span>{item.attachments.length} attached</span> : null}
                <Button
                  variant="ghost"
                  disabled={current.sending || !!change}
                  onClick={() => {
                    pauseQueue(id);
                    setChange({ key, text: item.text, remove: false });
                  }}
                >
                  Edit ↵
                </Button>
                <Button
                  variant="ghost"
                  disabled={current.sending || !!change}
                  onClick={() => {
                    pauseQueue(id);
                    setChange({ key, text: item.text, remove: true });
                  }}
                >
                  Remove ↵
                </Button>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
};
