/**
 * The Mail home (Figma H.3 `3166:135102`, H.3d `3166:135984`, MAIL-7): a
 * greeting with triage counts computed in code, one card per bucket, and the
 * draft to continue. Counts are taken only over the synced inbox
 * conversations and say so behind an info tip; a failed or empty sync never
 * shows "Nothing to reply to".
 */
import { Info, PenLine } from "lucide-react";
import { useMemo } from "react";
import type { ThreadSummary } from "../../../../_shared/office-accounts/types/mail";
import { UNIFIED_INBOX, threadKey, viewKeyOf, type MailState, type MailStore } from "../../model";
import { BUCKET_PREVIEW, TRIAGE_BUCKETS, greeting, triage, triageSentence, waitingAge, type TriageBucket } from "./triage-buckets";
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
  /** Only this mailbox's conversations and saved draft (the header's account switcher); all mailboxes when absent. */
  accountId?: string;
  /** "Open all": leaves the home for the chosen mailbox's inbox. Defaults to `onOpenInbox`. */
  onOpenAll?: () => void;
}

const RABBIT_SUGGESTIONS = ["Summarize newsletters", "Find receipts for November", "Who am I waiting on?"] as const;

function senderName(thread: ThreadSummary): string {
  const from = thread.lastFrom ?? thread.participants[0];
  return from ? (from.name || from.address) : "(unknown sender)";
}

/** For Waiting on, the person the owner waits for: the first participant who is not the owner. */
function counterpartName(thread: ThreadSummary, own: ReadonlySet<string>): string {
  const other = thread.participants.find((person) => !own.has(person.address.toLowerCase()));
  return other ? (other.name || other.address) : senderName(thread);
}

function savedAgo(savedAt: number | null, now: number): string {
  if (savedAt === null) return "Draft saved";
  const minutes = Math.max(0, Math.round((now - savedAt) / 60_000));
  if (minutes < 1) return "Draft saved just now";
  if (minutes < 60) return `Draft saved ${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return `Draft saved ${hours} ${hours === 1 ? "hour" : "hours"} ago`;
}

export function MailHome({ state, store, ownAddresses, now, onOpenInbox, onAskRabbit, accountId, onOpenAll = onOpenInbox }: MailHomeProps) {
  const inbox = state.views[viewKeyOf(UNIFIED_INBOX)];
  const synced = inbox !== undefined && inbox.loadedAt !== null;
  const threads = useMemo(
    () => (inbox
      ? inbox.threadKeys.map((key) => state.threads[key]).filter((thread): thread is ThreadSummary => thread !== undefined && (!accountId || thread.accountId === accountId))
      : []),
    [inbox, state.threads, accountId],
  );
  const summary = useMemo(() => triage(synced ? threads : [], ownAddresses, now), [synced, threads, ownAddresses, now]);
  const sentence = triageSentence(summary);
  const draft = Object.values(state.drafts).find((entry) => !entry.open && entry.savedRevision > 0 && (!accountId || entry.accountId === accountId)) ?? null;
  const basis = `Based on the last ${summary.basedOn} conversations.`;
  const own = useMemo(() => new Set(ownAddresses.map((address) => address.toLowerCase())), [ownAddresses]);

  const open = (thread: ThreadSummary) => {
    onOpenInbox();
    void store.openThread(threadKey(thread.accountId, thread.id));
  };

  return (
    <div className="mail-home">
      <header className="mail-home__greeting">
        <h2 className="mail-home__title">{greeting(new Date(now))}</h2>
        <p className="mail-home__sentence" aria-live="polite">
          {!synced ? (inbox?.status === "error" ? "Your inbox couldn't be checked. Nothing was changed." : "Checking your inbox…")
            : summary.basedOn === 0 ? "Your inbox is empty."
              : (
                <>
                  {sentence}
                  <span className="mail-home__info" role="img" aria-label={basis} title={basis}><Info size={12} aria-hidden="true" /></span>
                </>
              )}
        </p>
      </header>
      {onAskRabbit && (
        <AskRabbitBox example="Reply to Ada: Thu 3pm works" suggestions={RABBIT_SUGGESTIONS} onSubmit={onAskRabbit} lead="Ask a rabbit" />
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
                      <li key={thread.id}>
                        <button type="button" className="mail-home__row" onClick={() => open(thread)}>
                          <span className="mail-home__from">{bucket === "waitingOn" ? counterpartName(thread, own) : senderName(thread)}</span>
                          <span className="mail-home__subject">
                            {thread.subject || "(no subject)"}
                            {bucket === "waitingOn" && ` · ${waitingAge(thread, now)}`}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {items.length > 0 && <button type="button" className="oui-button oui-button--ghost mail-home__all" onClick={onOpenAll}>Open all</button>}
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
            <p className="mail-home__draft-meta">{savedAgo(draft.savedAt, now)}</p>
          </div>
          <button type="button" className="oui-button oui-button--primary" onClick={() => { onOpenInbox(); store.openDraft(draft.localId); }}>Resume draft</button>
        </section>
      )}
    </div>
  );
}
