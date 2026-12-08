import { AlertCircle, Mail, X } from "lucide-react";
import { EmptyState, Spinner, Toolbar, ToolbarButton } from "../../../_shared/office-ui";
import type { MailThread } from "../../../_shared/office-accounts/types/mail";
import type { MailState } from "../model";
import { useMailUi } from "./context";
import { useState } from "react";
import { MessageCard } from "./MessageCard";

export function ConversationMessages({ thread }: { thread: MailThread }) {
  const { entries } = useMailUi();
  const provider = entries.find((entry) => entry.account.id === thread.accountId)?.provider;
  const [expanded, setExpanded] = useState<string[]>(() => thread.messages.length ? [thread.messages[thread.messages.length - 1].id] : []);
  function toggle(id: string) {
    setExpanded((keys) => keys.includes(id) ? keys.filter((key) => key !== id) : [...keys, id]);
  }
  return (
    <div className="mail-reading__messages">
      {thread.messages.map((message) => (
        <MessageCard key={message.id} message={message} provider={provider} expanded={expanded.includes(message.id)} onToggle={() => toggle(message.id)} />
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
          <ConversationMessages key={open.key} thread={thread} />
        </>}
      </div>
    </div>
  );
}
