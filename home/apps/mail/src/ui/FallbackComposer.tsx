/**
 * A plain composer used when the full composer module is not part of the
 * build. It edits and saves the active draft through the store.
 */
import { useState } from "react";
import { Trash2, X } from "lucide-react";
import { Dialog, TextField } from "../../../_shared/office-ui";
import { formatMailAddress, type DraftIssue, type MailAddress } from "../../../_shared/office-accounts/types/mail";
import { parseAddressList } from "../../../_shared/office-accounts/mail/addresses";
import { textToHtml } from "../html";
import type { DraftState, MailStore } from "../model";

interface ComposerProps {
  store: MailStore;
  draft: DraftState;
  onClose: () => void;
}

const ISSUE_TEXT: Readonly<Record<DraftIssue, string>> = Object.freeze({
  no_recipients: "Add at least one recipient.",
  invalid_address: "One of the addresses is not valid.",
  too_many_recipients: "There are too many recipients.",
  subject_too_long: "The subject is too long.",
  too_many_attachments: "There are too many attachments.",
  too_large: "This message is too large to send.",
});

const formatList = (list: readonly MailAddress[]) => list.map(formatMailAddress).join(", ");

export function FallbackComposer({ store, draft, onClose }: ComposerProps) {
  const id = draft.localId;
  const [to, setTo] = useState(() => formatList(draft.draft.to));
  const [cc, setCc] = useState(() => formatList(draft.draft.cc));
  const [discard, setDiscard] = useState(false);
  const title = draft.kind === "new" ? "New message" : draft.kind === "forward" ? "Forward" : "Reply";

  const editBody = (text: string) => store.editDraft(id, { bodyText: text, bodyHtml: textToHtml(text).html });

  return (
    <section className="mail-composer" aria-label={title} data-mail-keys="off">
      <header className="mail-composer__header">
        <h2 className="mail-composer__title">{title}</h2>
        <button type="button" className="oui-icon-button" aria-label="Close draft" onClick={onClose}><X size={15} /></button>
      </header>
      <div className="mail-composer__fields">
        <TextField label="To" value={to} onChange={setTo} inputProps={{ onBlur: () => store.editDraft(id, { to: parseAddressList(to) }) }} />
        <TextField label="Cc" value={cc} onChange={setCc} inputProps={{ onBlur: () => store.editDraft(id, { cc: parseAddressList(cc) }) }} />
        <TextField label="Subject" value={draft.draft.subject} onChange={(subject) => store.editDraft(id, { subject })} />
        <TextField label="Message" multiline rows={10} value={draft.draft.bodyText} onChange={editBody} />
        {draft.quote && <details><summary>Show quoted text</summary><pre className="mail-composer__quote">{draft.quote.text}</pre></details>}
      </div>
      {(draft.issues.length > 0 || draft.error) && (
        <ul className="mail-composer__issues" role="alert">
          {draft.issues.map((issue) => <li key={issue}>{ISSUE_TEXT[issue]}</li>)}
          {draft.error && <li>{draft.error.message}</li>}
        </ul>
      )}
      <footer className="mail-composer__footer">
        <span className="mail-composer__status" aria-live="polite">
          {draft.saving ? "Saving…" : draft.savedAt !== null && draft.savedRevision === draft.revision && !draft.error ? "Draft saved" : ""}
        </span>
        <button type="button" className="oui-button oui-button--ghost" onClick={() => setDiscard(true)}>
          <Trash2 size={14} aria-hidden="true" /> Discard
        </button>
        <button
          type="button"
          className="oui-button oui-button--primary"
          disabled={draft.saving}
          onClick={() => {
            store.editDraft(id, { to: parseAddressList(to), cc: parseAddressList(cc) });
            void store.saveDraft(id);
          }}
        >
          Save draft
        </button>
      </footer>
      <Dialog open={discard} onClose={() => setDiscard(false)} title="Discard this draft?" footer={
        <button type="button" className="oui-button oui-button--danger" onClick={() => { setDiscard(false); void store.discardDraft(id); }}>Discard draft</button>
      } />
    </section>
  );
}
