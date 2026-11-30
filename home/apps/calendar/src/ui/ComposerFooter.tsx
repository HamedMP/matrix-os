/**
 * The composer's footer: validation messages, Cancel, and the primary action.
 * With guests the primary action is Send invite (or Send update), which only
 * opens a confirmation naming every recipient; the store is called from that
 * confirmation. Without guests it saves and notifies no one.
 *
 * An update reaches the guests the provider lists when it writes, so the
 * confirmation names the list read from the provider just before it opens,
 * and the store refuses the send when that list changed after the owner
 * confirmed. The confirmation then stays open with the new list.
 */
import { useState } from "react";
import { ConfirmSend } from "../../../_shared/office-ui";
import type { CalendarStore } from "../model";
import { GUEST_LIST_CHANGED_MESSAGE } from "../model/store-writes";
import type { DraftState } from "../model/drafts";
import { inviteRecipients } from "./composer-helpers";
import { issueText } from "./composerOptions";
import { formatEventWhen } from "./format";

export interface ComposerFooterProps {
  store: CalendarStore;
  draftState: DraftState;
  /** The grid's zone, for the confirmation's time text of all-day drafts. */
  viewZone: string;
  attempted: boolean;
  onAttempt(): void;
}

/** What the primary button says and whether it may act. */
function primaryAction(draftState: DraftState): { label: string; sendsInvites: boolean; blocked: boolean } {
  const sendsInvites = inviteRecipients(draftState).length > 0;
  const editing = draftState.mode === "edit";
  return {
    label: sendsInvites ? (editing ? "Send update" : "Send invite") : "Save",
    sendsInvites,
    blocked: !draftState.draft.title.trim() || draftState.issues.length > 0,
  };
}

export function ComposerFooter({ store, draftState, viewZone, attempted, onAttempt }: ComposerFooterProps) {
  /**
   * The open confirmation: its recipients and the draft it was opened for.
   * It shows only while that same draft is open, so a lookup that finishes
   * after the owner moved to another draft never confirms that draft.
   */
  const [confirmation, setConfirmation] = useState<{ recipients: string[]; draft: DraftState["draft"] } | null>(null);
  const confirming = confirmation !== null && confirmation.draft === draftState.draft ? confirmation.recipients : null;
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const { draft } = draftState;
  const saving = draftState.status === "saving";
  const action = primaryAction(draftState);
  const messages = [...(attempted ? draftState.issues.map(issueText) : []), ...(draftState.error ? [draftState.error] : [])];

  async function openConfirmation() {
    const forDraft = draftState.draft;
    // A new event has no guest list elsewhere: its guests are the draft's.
    if (draftState.mode === "create") {
      setConfirmation({ recipients: inviteRecipients(draftState), draft: forDraft });
      return;
    }
    setChecking(true);
    const recipients = await store.readDraftRecipients();
    setChecking(false);
    if (recipients) setConfirmation({ recipients, draft: forDraft });
  }

  async function send(recipients: string[]) {
    const forDraft = confirmation?.draft;
    if (forDraft === undefined || forDraft !== draftState.draft) {
      setConfirmation(null);
      return;
    }
    setNotice(null);
    if (await store.saveDraft({ sendInvites: true, recipients, confirmedDraft: forDraft })) {
      setConfirmation(null);
      return;
    }
    if (store.getSnapshot().draft?.error !== GUEST_LIST_CHANGED_MESSAGE) {
      setConfirmation(null);
      return;
    }
    const fresh = await store.readDraftRecipients();
    setConfirmation(fresh ? { recipients: fresh, draft: forDraft } : null);
    if (fresh) setNotice(GUEST_LIST_CHANGED_MESSAGE);
  }

  function onPrimary() {
    onAttempt();
    if (action.blocked || saving || checking) return;
    if (action.sendsInvites) void openConfirmation();
    else void store.saveDraft({ sendInvites: false });
  }

  function cancelConfirmation() {
    setConfirmation(null);
    setNotice(null);
  }

  return (
    <div className="cal-composer__foot">
      {messages.length > 0 && (
        <ul className="cal-composer__errors" role="alert">
          {messages.map((text) => <li key={text}>{text}</li>)}
        </ul>
      )}
      <div className="cal-composer__actions">
        <button type="button" className="oui-button" onClick={() => store.closeDraft()} disabled={saving}>Cancel</button>
        <button type="button" className="oui-button oui-button--primary" onClick={onPrimary} disabled={saving || checking} aria-busy={saving || checking || undefined}>
          {saving ? "Saving…" : action.label}
        </button>
      </div>
      <ConfirmSend
        open={confirming !== null}
        kind="invite"
        title={draftState.mode === "edit" ? "Send the updated invitation?" : "Send this invitation?"}
        confirmLabel={action.label}
        recipients={confirming ?? []}
        summary={`${draft.title.trim()} · ${formatEventWhen(draft, draft.allDay ? viewZone : draft.timeZone)}`}
        busy={saving}
        error={notice}
        onCancel={cancelConfirmation}
        onConfirm={() => send(confirming ?? [])}
      />
    </div>
  );
}
