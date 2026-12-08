import { useEffect, useState, type CSSProperties } from "react";
import type { SpaceNote } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsClient } from "./agents-client.js";

const muted: CSSProperties = { color: "var(--text-tertiary, var(--muted-foreground))" };
const border: CSSProperties = { borderColor: "var(--border-subtle, var(--border))" };

/** 80.6 shared notes: append-only per space, readable by every child; text renders as text only. */
export function SharedNotes({ client, nodeId }: { client: AgentsClient; nodeId: string }) {
  const [notes, setNotes] = useState<SpaceNote[] | null>(null);
  const [older, setOlder] = useState(0);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    client.nodes.notes(nodeId).then((result) => {
      if (!live) return;
      setNotes(result.notes);
      setOlder(result.olderEvicted);
    }, () => { if (live) setError("Notes unavailable · Retry"); });
    return () => { live = false; };
  }, [client, nodeId]);

  async function append() {
    const text = draft.trim();
    if (!text) return;
    try {
      const note = await client.nodes.appendNote(nodeId, text);
      setNotes((current) => [...(current ?? []), note].slice(-500));
      setDraft("");
      setError(null);
    } catch (failure: unknown) {
      console.warn("[agents] note append failed:", failure instanceof Error ? failure.name : "unknown_error");
      setError("Note not saved · Retry");
    }
  }

  return <section aria-label="Shared notes" className="flex flex-col gap-1.5 rounded-lg border p-2 text-xs" style={border}>
    <h3 className="font-medium">Shared notes</h3>
    {older > 0 ? <p style={muted}>{older} older notes</p> : null}
    {notes === null && !error ? <p style={muted}>Loading…</p> : null}
    {notes?.length === 0 ? <p style={muted}>No notes yet. Children read these with matrix read.</p> : null}
    <ol className="flex max-h-48 flex-col gap-1 overflow-y-auto">
      {notes?.map((note) => <li key={note.id}><span className="font-medium">{note.author}</span> <span className="whitespace-pre-wrap">{note.text}</span></li>)}
    </ol>
    <form className="flex gap-1" onSubmit={(event) => {
      event.preventDefault();
      void append();
    }}>
      <input value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={2_048} aria-label="Add a note" placeholder="Add a note for every child"
        className="min-w-0 flex-1 rounded border px-1.5 py-0.5" style={border} />
      <button type="submit" className="rounded border px-1.5" style={border}>Add</button>
    </form>
    {error ? <p role="alert" style={{ color: "#B91C1C" }}>{error}</p> : null}
  </section>;
}
