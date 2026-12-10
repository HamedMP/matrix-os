import { useEffect, useState } from "react";
import { BookOpen } from "lucide-react";
import type { SpaceNote } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsClient } from "./agents-client.js";
import { formatAge } from "./inbox-model.js";
import { Button } from "../Button.js";
import { Input } from "../Input.js";
import "./shared-notes.css";

/**
 * 80.6 shared notes (Figma 3191:170523): append-only per space, readable by every child; each note shows its author
 * and age, and text renders as text only.
 */
export function SharedNotes({ client, nodeId, now }: { client: AgentsClient; nodeId: string; now?: number }) {
  const [notes, setNotes] = useState<SpaceNote[] | null>(null);
  const [older, setOlder] = useState(0);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const at = now ?? Date.now();

  useEffect(() => {
    let live = true;
    client.nodes.notes(nodeId).then((result) => {
      if (!live) return;
      setNotes(result.notes);
      setOlder(result.olderEvicted);
      setLoadFailed(false);
    }, (failure: unknown) => {
      console.warn("[agents] notes load failed:", failure instanceof Error ? failure.name : "unknown_error");
      if (live) setLoadFailed(true);
    });
    return () => { live = false; };
  }, [client, nodeId, attempt]);

  async function append() {
    const text = draft.trim();
    if (!text || saving) return;
    setSaving(true);
    try {
      const note = await client.nodes.appendNote(nodeId, text);
      setNotes((current) => [...(current ?? []), note].slice(-500));
      setDraft("");
      setError(null);
    } catch (failure: unknown) {
      console.warn("[agents] note append failed:", failure instanceof Error ? failure.name : "unknown_error");
      setError("Note not saved. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-label="Shared notes" className="st-notes ph-no-capture">
      <header className="st-notes-head">
        <BookOpen aria-hidden size={14} />
        <h3>Shared notes</h3>
        <span className="sx-spacer" />
        <span className="st-notes-meta">notes.md</span>
      </header>
      {older > 0 ? <p className="st-notes-meta st-notes-pad">{older} older notes</p> : null}
      {loadFailed ? (
        <div className="st-notes-pad st-notes-failed">
          <p role="alert" className="st-notes-meta">Notes unavailable.</p>
          <Button tone="studio" variant="ghost" size="sm" onClick={() => { setLoadFailed(false); setAttempt((value) => value + 1); }}>Retry</Button>
        </div>
      ) : null}
      {notes === null && !loadFailed ? <p className="st-notes-meta st-notes-pad">Loading…</p> : null}
      {notes?.length === 0 ? <p className="st-notes-meta st-notes-pad">No notes yet. Children read these with matrix read.</p> : null}
      {notes && notes.length > 0 ? (
        <ol className="st-notes-list">
          {notes.map((note) => (
            <li key={note.id}>
              <div className="st-notes-line"><span className="st-notes-author">{note.author}</span><span className="sx-spacer" /><span className="st-notes-meta">{formatAge(note.createdAt, at)}</span></div>
              <p className="st-notes-text">{note.text}</p>
            </li>
          ))}
        </ol>
      ) : null}
      <p className="st-notes-meta st-notes-pad">Shared with all child agents.</p>
      <form className="st-notes-form" onSubmit={(event) => {
        event.preventDefault();
        void append();
      }}>
        <Input tone="studio" value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={2_048} aria-label="Add a note" placeholder="Add a note for every child" className="st-notes-input" />
        <Button tone="studio" variant="secondary" size="sm" type="submit" disabled={!draft.trim() || saving}>Add</Button>
      </form>
      {error ? <p role="alert" className="st-notes-error">{error}</p> : null}
    </section>
  );
}
