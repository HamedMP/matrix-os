/**
 * The reading pane: the open conversation with its actions. Earlier messages
 * start collapsed and the latest is expanded. Replying opens a draft in the
 * composer; nothing here sends mail. Replies answer the last sent message,
 * never the owner's own unsent draft; a stored draft has an Edit action that
 * opens it in the composer.
 */
import { useState } from "react";
import { AlertCircle, ArrowLeft, ArrowRight, Flag, FlagOff, Forward, Mail, Package, Reply, ReplyAll, Sparkles, Trash2, X } from "lucide-react";
import { EmptyState, Skeleton, Toolbar, ToolbarButton, ToolbarGroup, askContextLabel } from "../../../_shared/office-ui";
import type { MailMessage, MailThread } from "../../../_shared/office-accounts/types/mail";
import { sanitizeForQuote } from "../html";
import type { DraftKind, MailState, ThreadKey } from "../model";
import { useMailUi } from "./context";
import { MessageCard } from "./MessageCard";

/** The newest message that is not an unsent draft: the one Reply, Reply all and Forward answer. */
function lastSentMessage(thread: MailThread): MailMessage | undefined {
  for (let i = thread.messages.length - 1; i >= 0; i -= 1) if (!thread.messages[i].draftId) return thread.messages[i];
  return undefined;
}

function Conversation({ thread, threadKey, flagged }: { thread: MailThread; threadKey: ThreadKey; flagged: boolean }) {
  const ui = useMailUi();
  const { store, entries } = ui;
  const provider = entries.find((entry) => entry.account.id === thread.accountId)?.provider;
  const latest = thread.messages[thread.messages.length - 1];
  const lastSent = lastSentMessage(thread);
  const [expanded, setExpanded] = useState<readonly string[]>(() => (latest ? [latest.id] : []));
  const keys = [threadKey];
  const canRespond = lastSent !== undefined;
  const respond = (kind: Exclude<DraftKind, "new">) => {
    if (lastSent) void store.respond(kind, { key: threadKey, messageId: lastSent.id });
  };
  // Provider HTML goes through the quote sanitiser before it reaches the composer.
  const editDraft = (message: MailMessage) => void store.editProviderDraft(threadKey, message.id, {
    bodyHtml: message.bodyHtml ? sanitizeForQuote(message.bodyHtml) : undefined,
  });
  const toggle = (id: string) => setExpanded((current) => (current.includes(id) ? current.filter((x) => x !== id) : [...current, id]));
  const subject = thread.subject.trim() || "(no subject)";
  const expandedSet = new Set(expanded);

  // M.1 thread toolbar: seven 16px icons 14px apart, Close at the far end.
  return (
    <div className="mail-reading">
      <Toolbar label="Conversation actions" className="mail-reading__toolbar">
        <ToolbarGroup label="Respond">
          <ToolbarButton label="Reply" icon={<Reply size={16} />} shortcut="R" disabled={!canRespond} onClick={() => respond("reply")} />
          <ToolbarButton label="Reply all" icon={<ReplyAll size={16} />} shortcut="A" disabled={!canRespond} onClick={() => respond("replyAll")} />
          <ToolbarButton label="Forward" icon={<Forward size={16} />} shortcut="F" disabled={!canRespond} onClick={() => respond("forward")} />
        </ToolbarGroup>
        <ToolbarGroup label="Triage">
          <ToolbarButton label="Archive" icon={<Package size={16} />} shortcut="E" onClick={() => void store.archive(keys)} />
          <ToolbarButton label="Move to trash" icon={<Trash2 size={16} />} shortcut="#" onClick={() => void store.trash(keys)} />
          <ToolbarButton
            label={flagged ? "Unflag" : "Flag"}
            icon={flagged ? <FlagOff size={16} /> : <Flag size={16} />}
            pressed={flagged}
            shortcut="S"
            onClick={() => void store.setFlag(!flagged, keys)}
          />
          <ToolbarButton label="Mark as unread" icon={<Mail size={16} />} shortcut="Shift+U" onClick={() => void store.markRead(false, keys)} />
        </ToolbarGroup>
        <ToolbarButton className="mail-reading__toolbar-end" label="Close conversation" icon={<X size={16} />} shortcut="Esc" onClick={() => store.closeThread()} />
      </Toolbar>
      <div className="mail-reading__scroll">
        <h2 className="mail-reading__subject">{subject}</h2>
        <div className="mail-reading__messages">
          {thread.messages.map((message) => (
            <MessageCard
              key={message.id}
              message={message}
              provider={provider}
              expanded={expandedSet.has(message.id)}
              onToggle={() => toggle(message.id)}
              onEditDraft={message.draftId ? () => editDraft(message) : undefined}
            />
          ))}
        </div>
        {canRespond && (
          <div className="mail-reading__respond">
            <button type="button" className="oui-button" onClick={() => respond("reply")}><ArrowLeft size={12} aria-hidden="true" /> Reply</button>
            <button type="button" className="oui-button" onClick={() => respond("replyAll")}><ArrowLeft size={12} aria-hidden="true" /> Reply all</button>
            <button type="button" className="oui-button" onClick={() => respond("forward")}><ArrowRight size={12} aria-hidden="true" /> Forward</button>
          </div>
        )}
        {ui.askAbout && ui.agentOpen && (
          <button
            type="button"
            className="mail-ask-chip"
            aria-keyshortcuts="Meta+J Control+J"
            onClick={() => ui.askAbout?.(askContextLabel({ kind: "message", text: subject, anchor: { label: "", ref: "" } }))}
          >
            <Sparkles size={14} className="mail-ask-chip__icon" aria-hidden="true" />
            <span className="mail-ask-chip__label">Ask about “{subject}”</span>
            <kbd className="mail-kbd" aria-hidden="true">⌘J</kbd>
          </button>
        )}
      </div>
    </div>
  );
}

function ReadingSkeleton() {
  return (
    <div className="mail-reading mail-reading--loading" aria-busy="true" aria-label="Loading conversation">
      <div className="mail-reading__scroll">
        <Skeleton width="55%" height={20} />
        <div className="mail-reading__skeleton-card"><Skeleton lines={2} /><Skeleton lines={6} /></div>
      </div>
    </div>
  );
}

export function ReadingPane({ state }: { state: MailState }) {
  const { store } = useMailUi();
  const open = state.openThread;
  if (!open) {
    const count = state.selection.keys.length;
    return (
      <div className="mail-reading mail-reading--empty">
        <EmptyState
          icon={<Mail />}
          headline={count > 0 ? `${count} selected` : "No conversation open"}
          description={count > 0 ? "Use the actions above the list, or drag the conversations onto a folder." : "Choose a conversation to read it here. Press ? for keyboard shortcuts."}
        />
      </div>
    );
  }
  if (open.thread) {
    return (
      <div className="mail-reading-wrap">
        {open.error && (
          <div className="mail-pane-error" role="alert">
            <AlertCircle size={14} aria-hidden="true" />
            <span>{open.error.message} Showing the saved copy.</span>
            <button type="button" className="oui-button oui-button--ghost" onClick={() => void store.openThread(open.key)}>Retry</button>
          </div>
        )}
        <Conversation key={open.key} thread={open.thread} threadKey={open.key} flagged={state.threads[open.key]?.flagged ?? false} />
      </div>
    );
  }
  if (open.status === "error") {
    return (
      <div className="mail-reading mail-reading--empty" role="alert">
        <EmptyState
          icon={<AlertCircle />}
          headline="This conversation could not be opened"
          description={open.error?.message}
          action={{ label: "Try again", onClick: () => void store.openThread(open.key) }}
          secondaryAction={{ label: "Close", onClick: () => store.closeThread() }}
        />
      </div>
    );
  }
  return <ReadingSkeleton />;
}
