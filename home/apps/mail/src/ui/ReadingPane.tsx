import { AlertCircle, Archive, Flag, Mail, MailOpen, Reply, Trash2, X } from "lucide-react";
import { EmptyState, Spinner, Toolbar, ToolbarButton } from "../../../_shared/office-ui";
import type { MailThread } from "../../../_shared/office-accounts/types/mail";
import type { MailState } from "../model";
import { useMailUi } from "./context";
import { useState } from "react";
import { MessageCard } from "./MessageCard";
import { sanitizeForQuote } from "../html";
import type { ThreadKey } from "../model";

export function ConversationMessages({ thread, threadKey }: { thread: MailThread; threadKey: ThreadKey }) {
  const { entries, store } = useMailUi();
  const provider = entries.find((entry) => entry.account.id === thread.accountId)?.provider;
  const [expanded, setExpanded] = useState<string[]>(() => thread.messages.length ? [thread.messages[thread.messages.length - 1].id] : []);
  function toggle(id: string) {
    setExpanded((keys) => keys.includes(id) ? keys.filter((key) => key !== id) : [...keys, id]);
  }
  return (
    <div className="mail-reading__messages">
      {thread.messages.map((message) => (
        <MessageCard key={message.id} message={message} provider={provider} expanded={expanded.includes(message.id)} onToggle={() => toggle(message.id)}
          onEditDraft={message.draftId ? () => void store.editProviderDraft(threadKey, message.id, {
            bodyHtml: message.bodyHtml ? sanitizeForQuote(message.bodyHtml) : undefined,
          }) : undefined}
        />
      ))}
    </div>
  );
}

export function ReadingPane({ state }: { state: MailState }) {
  const { store } = useMailUi();
  const open = state.openThread;
  if (!open) return <EmptyState icon={<Mail />} headline="No conversation open" description="Choose a conversation to read it here." />;
  const thread = open.thread;
  return (
    <div className="mail-reading">
      <Toolbar label="Conversation actions">
        {thread && <>
          <ToolbarButton label="Reply" icon={<Reply size={15} />} onClick={() => void store.respond("reply", { key: open.key })} />
          <ToolbarButton label="Archive" icon={<Archive size={15} />} onClick={() => void store.archive([open.key])} />
          <ToolbarButton label="Move to trash" icon={<Trash2 size={15} />} onClick={() => void store.trash([open.key])} />
          <ToolbarButton label="Mark as unread" icon={<MailOpen size={15} />} onClick={() => void store.markRead(false, [open.key])} />
          <ToolbarButton label={state.threads[open.key]?.flagged ? "Unflag" : "Flag"} icon={<Flag size={15} />}
            onClick={() => void store.setFlag(!state.threads[open.key]?.flagged, [open.key])} />
        </>}
        <ToolbarButton label="Close conversation" icon={<X size={15} />} onClick={store.closeThread} />
      </Toolbar>
      <div className="mail-reading__scroll">
        {open.error && <div role="alert">
          <EmptyState icon={<AlertCircle />} headline="This conversation could not be opened" description={open.error.message}
            action={{ label: "Try again", onClick: () => void store.openThread(open.key) }} />
        </div>}
        {!thread && !open.error && <Spinner label="Loading conversation" />}
        {thread && <>
          <h2 className="mail-reading__subject">{thread.subject.trim() || "(no subject)"}</h2>
          <ConversationMessages key={open.key} thread={thread} threadKey={open.key} />
        </>}
      </div>
    </div>
  );
}
