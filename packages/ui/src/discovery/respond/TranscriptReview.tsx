import { useState } from "react";
import { Check, Pencil, Trash2 } from "lucide-react";
import { DELETE_CONFIRMATION, SESSION_LIMITS, type RespondentSession } from "@matrix-os/contracts/discovery";
import { DiscoverDialog as Dialog } from "../primitives/DiscoverDialog.js";
import { DialogFooter } from "../../DialogFooter.js";
import { DialogTitle } from "../../DialogTitle.js";
import { elapsedLabel, turnCount } from "./session-view.js";

/** 78.6 Review: fix lines (marked Edited), choose name and audio, then Share or delete everything. */
export function TranscriptReview({ session, now, busy, onEdit, onShare, onDelete }: {
  session: RespondentSession;
  now: number;
  busy: boolean;
  onEdit: (seq: number, text: string) => Promise<boolean>;
  onShare: (choices: { showName: boolean; keepAudio: boolean }) => void;
  onDelete: (confirm: string) => void;
}) {
  const [editing, setEditing] = useState<{ seq: number; text: string } | null>(null);
  const [showName, setShowName] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirm, setConfirm] = useState("");
  const minutes = elapsedLabel(session, now).split(":")[0]!.replace(/^0/, "");
  return (
    <div className="mdisc-review">
      <div className="mdisc-review-main">
        <h2>Check your transcript <span className="mdisc-muted">{minutes} min · {turnCount(session)} turns</span></h2>
        <p className="mdisc-muted">Fix anything {session.interviewer} got wrong. Nothing is shared until you press Share.</p>
        <ol className="mdisc-card mdisc-review-lines">
          {session.segments.map((segment) => (
            <li key={segment.seq}>
              <span className={segment.speaker === "interviewer" ? "mdisc-speaker-ai" : "mdisc-muted"}>{segment.speaker === "interviewer" ? session.interviewer : "You"}</span>
              {editing?.seq === segment.seq ? (
                <form className="mdisc-inline-add" onSubmit={async (e) => { e.preventDefault(); if (await onEdit(segment.seq, editing.text)) setEditing(null); }}>
                  <input aria-label="Edit your answer" value={editing.text} maxLength={SESSION_LIMITS.segmentTextMax} onChange={(e) => setEditing({ seq: segment.seq, text: e.target.value })} />
                  <button type="submit" className="mdisc-button" disabled={busy || !editing.text.trim()}>Save</button>
                  <button type="button" className="mdisc-button" onClick={() => setEditing(null)}>Cancel</button>
                </form>
              ) : (
                <p>{segment.text}</p>
              )}
              {segment.edited ? <span className="mdisc-pill mdisc-pill-info">Edited</span> : <span />}
              {segment.speaker === "respondent" && editing?.seq !== segment.seq
                ? <button type="button" className="mdisc-icon" aria-label="Edit this line" onClick={() => setEditing({ seq: segment.seq, text: segment.text })}><Pencil size={14} /></button>
                : <span />}
            </li>
          ))}
        </ol>
      </div>
      <aside className="mdisc-review-side">
        <section className="mdisc-card">
          <h3>Sharing</h3>
          <label className="mdisc-switch-row">
            <span><strong>Show my name with these findings</strong><small className="mdisc-muted">Off means findings show only “{session.hiddenNameLabel}”.</small></span>
            <input type="checkbox" role="switch" checked={showName} onChange={(e) => setShowName(e.target.checked)} />
          </label>
          <label className="mdisc-switch-row">
            <span><strong>Keep the audio</strong><small className="mdisc-muted">{session.mode === "text" ? "No audio was recorded." : "Off deletes the recording now."}</small></span>
            <input type="checkbox" role="switch" checked={false} disabled={session.mode === "text"} onChange={() => undefined} />
          </label>
        </section>
        <div className="mdisc-review-actions">
          <button type="button" className="mdisc-link" onClick={() => setDeleting(true)}><Trash2 size={14} aria-hidden="true" /> Delete everything</button>
          <button type="button" className="mdisc-button mdisc-button-dark mdisc-push" disabled={busy} onClick={() => onShare({ showName, keepAudio: false })}><Check size={14} aria-hidden="true" /> Share transcript</button>
        </div>
      </aside>
      {deleting ? (
        <Dialog open onClose={() => setDeleting(false)} aria-label="Delete everything" className="mdisc-dialog">
          <form onSubmit={(e) => { e.preventDefault(); onDelete(confirm); }}>
            <DialogTitle>Delete everything you said?</DialogTitle>
            <p className="mdisc-muted">This removes your answers for good. It cannot be undone. Type {DELETE_CONFIRMATION} to confirm.</p>
            <label className="mdisc-field"><span>Confirmation</span><input value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-label="Type DELETE to confirm" /></label>
            <DialogFooter>
              <button type="button" className="mdisc-button" onClick={() => setDeleting(false)}>Keep my answers</button>
              <button type="submit" className="mdisc-button mdisc-button-danger" disabled={confirm !== DELETE_CONFIRMATION || busy}>Delete everything</button>
            </DialogFooter>
          </form>
        </Dialog>
      ) : null}
    </div>
  );
}
