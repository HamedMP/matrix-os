/**
 * The Mail home (Figma H.3 `3166:135102`, MAIL-7): a greeting with triage
 * counts computed in code, one card per bucket, and the draft to continue.
 * Counts are taken only over the synced inbox conversations and say so; a
 * failed or empty sync never shows "Nothing needs a reply".
 */
import { PenLine } from "lucide-react";
import { useMemo } from "react";
import type { ThreadSummary } from "../../../../_shared/office-accounts/types/mail";
import { UNIFIED_INBOX, threadKey, viewKeyOf, type MailState, type MailStore } from "../../model";
import { BUCKET_PREVIEW, TRIAGE_BUCKETS, greeting, triage, triageSentence, type TriageBucket } from "./triage-buckets";
import { AskRabbitBox } from "../../../../_shared/office-ui";
import "./mail-home.css";

const TITLES: Record<TriageBucket, string> = { needsReply: "Needs reply", waitingOn: "Waiting on", newsletters: "Newsletters", receipts: "Receipts" };

export interface MailHomeProps {
  state: MailState;
  store: MailStore;
  ownAddresses: readonly string[];
  now: number;
  /** Leaves the home for the inbox list. */
  onOpenInbox: () => void;
  /** Ask a rabbit (MAIL-7): runs the request in the Mail agent; drafts stay drafts until the owner sends. */
  onAskRabbit?: (text: string) => void;
}

const RABBIT_SUGGESTIONS = ["Summarize newsletters", "Find receipts for November", "Who am I waiting on?"] as const;

function senderName(thread: ThreadSummary): string {
  const from = thread.lastFrom ?? thread.participants[0];
  return from ? (from.name || from.address) : "(unknown sender)";
}

export function MailHome({ state, store, ownAddresses, now, onOpenInbox, onAskRabbit }: MailHomeProps) {
  const inbox = state.views[viewKeyOf(UNIFIED_INBOX)];
  const synced = inbox !== undefined && inbox.loadedAt !== null;
  const stale = inbox?.status === "error" || inbox?.error != null;
  const threads = useMemo(
    () => (inbox ? inbox.threadKeys.map((key) => state.threads[key]).filter((thread): thread is ThreadSummary => thread !== undefined) : []),
    [inbox, state.threads],
  );
  const summary = useMemo(() => triage(synced ? threads : [], ownAddresses, now), [synced, threads, ownAddresses, now]);
  const sentence = triageSentence(summary);
  const draft = Object.values(state.drafts).find((entry) => !entry.open && entry.savedRevision > 0) ?? null;

  const open = (thread: ThreadSummary) => {
    onOpenInbox();
    void store.openThread(threadKey(thread.accountId, thread.id));
  };

  return (
    <div className="mail-home">
      <header className="mail-home__greeting">
        <h2 className="mail-home__title">{greeting(new Date(now))}</h2>
        <p className="mail-home__sentence" aria-live="polite">
          {stale ? (synced ? "Couldn't refresh your inbox. Showing saved triage." : "Your inbox couldn't be checked.")
            : !synced ? "Checking your inbox…"
            : summary.basedOn === 0 ? "Your inbox is empty."
              : <>{sentence} <span className="mail-home__basis">Based on the last {summary.basedOn} conversations.</span></>}
        </p>
      </header>
      {onAskRabbit && (
        <AskRabbitBox example="Reply to Ada that Thursday 3pm works" suggestions={RABBIT_SUGGESTIONS} onSubmit={onAskRabbit} lead="Ask a rabbit to draft" />
      )}
      {synced && summary.basedOn > 0 && (
        <div className="mail-home__buckets">
          {TRIAGE_BUCKETS.map((bucket) => {
            const items = summary.buckets[bucket];
            return (
              <section key={bucket} className="mail-home__bucket" aria-labelledby={`mail-home-${bucket}`}>
                <h3 id={`mail-home-${bucket}`} className="mail-home__bucket-title">
                  {TITLES[bucket]} <span className={`mail-home__count mail-home__count--${bucket}`}>{items.length}</span>
                </h3>
                {items.length === 0 ? (
                  <p className="mail-home__muted">None right now.</p>
                ) : (
                  <ul className="mail-home__rows">
                    {items.slice(0, BUCKET_PREVIEW).map((thread) => (
                      <li key={threadKey(thread.accountId, thread.id)}>
                        <button type="button" className="mail-home__row" onClick={() => open(thread)}>
                          <span className="mail-home__from">{senderName(thread)}</span>
                          <span className="mail-home__subject">{thread.subject || "(no subject)"}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {items.length > 0 && <button type="button" className="oui-button oui-button--ghost mail-home__all" onClick={onOpenInbox}>Open all</button>}
              </section>
            );
          })}
        </div>
      )}
      {draft && (
        <section className="mail-home__draft" aria-label="Continue your draft">
          <PenLine size={16} aria-hidden="true" />
          <div className="mail-home__draft-body">
            <p className="mail-home__eyebrow">Continue your draft</p>
            <p className="mail-home__draft-subject">{draft.draft.subject || "(no subject)"}</p>
          </div>
          <button type="button" className="oui-button oui-button--primary" onClick={() => { onOpenInbox(); store.openDraft(draft.localId); }}>Resume draft</button>
        </section>
      )}
    </div>
  );
}
