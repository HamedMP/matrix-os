"use client";

import { Sparkle, X } from "lucide-react";

export interface VoiceNote { noteId: string; text: string; detail?: string }

/** "Noted: Sam housemate · Maya friend" (Figma C2). Each chip can be removed so WS-7 can correct it. */
export function NotedChips({ notes, onRemove }: { notes: readonly VoiceNote[]; onRemove?: (noteId: string) => void }) {
  if (notes.length === 0) return null;
  return <div className="matrix-voice-noted">
    <span className="matrix-voice-noted-label">Noted:</span>
    <ul aria-label="Noted">
      {notes.map((note) => <li key={note.noteId}>
        <Sparkle size={11} aria-hidden="true" /><strong>{note.text}</strong>{note.detail ? <span>{note.detail}</span> : null}
        {onRemove ? <button type="button" aria-label={`Remove ${note.text}`} onClick={() => onRemove(note.noteId)}><X size={10} aria-hidden="true" /></button> : null}
      </li>)}
    </ul>
  </div>;
}
