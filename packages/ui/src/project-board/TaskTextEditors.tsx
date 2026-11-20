"use client";

import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { chipButtonClass, focusOnMount, focusRing, tone } from "./board-style.js";
import { markdownClass } from "./TaskTimeline.js";
import { TASK_LIMITS, type ProjectTask } from "./types.js";
import type { UpdateResult } from "./use-project-board.js";

/** Saves the text; `base` is the server copy to save over after the person chose "Keep mine". */
export type TextSave = (text: string, base?: ProjectTask) => Promise<UpdateResult>;

/**
 * Spec 2699 journey 7: the person's text stays on screen next to the version
 * that won the race, and they pick one. Nothing is overwritten silently.
 */
function ConflictChoice({ field, mine, theirs, busy, onKeepMine, onUseTheirs }: {
  field: string; mine: string; theirs: string; busy: boolean; onKeepMine(): void; onUseTheirs(): void;
}) {
  return <div role="alert" aria-label={`The ${field} changed while you were editing`} className="mt-2 rounded-[14px] border p-3 text-[13px]"
    style={{ borderColor: "var(--warning, var(--border-default, var(--border)))", ...tone.primary }}>
    <p className="font-medium">Someone else changed the {field} while you were editing.</p>
    <div className="mt-2 grid grid-cols-2 gap-2 max-[560px]:grid-cols-1">
      {([["Yours", mine], ["Theirs", theirs]] as const).map(([label, text]) => <div key={label} className="min-w-0">
        <p className="mb-1 text-[12px] font-medium" style={tone.muted}>{label}</p>
        <div className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-[10px] px-2 py-1.5"
          style={{ background: "var(--bg-sunken, var(--muted))" }}>{text.trim() ? text : <span style={tone.muted}>Empty</span>}</div>
      </div>)}
    </div>
    <div className="mt-2 flex justify-end gap-2">
      <button type="button" className={chipButtonClass} style={tone.secondary} disabled={busy} onClick={onUseTheirs}>Use theirs</button>
      <button type="button" className={chipButtonClass} style={tone.primary} disabled={busy} onClick={onKeepMine}>Keep mine</button>
    </div>
  </div>;
}

/** Tracks a lost save: the server's copy, and a re-save over it. */
function useConflict(onSave: TextSave) {
  const [conflict, setConflict] = useState<ProjectTask | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (text: string, base?: ProjectTask): Promise<boolean> => {
    setBusy(true);
    try {
      const result = await onSave(text, base);
      setConflict(result.conflict ?? null);
      return result.task !== undefined;
    } finally {
      setBusy(false);
    }
  };
  return { conflict, busy, save, clear: () => setConflict(null) };
}

export function TitleEditor({ title, onSave }: { title: string; onSave: TextSave }) {
  const [value, setValue] = useState(title);
  const [focused, setFocused] = useState(false);
  const [shown, setShown] = useState(title);
  const { conflict, busy, save, clear } = useConflict(onSave);
  // Follow edits from elsewhere, but never while the person is typing or deciding a conflict.
  if (title !== shown && !focused && !conflict) { setShown(title); setValue(title); }
  const commit = () => {
    const trimmed = value.trim();
    if (!trimmed) { setValue(title); return; }
    if (trimmed !== title) void save(trimmed);
  };
  return <div className="shrink-0 px-5 pb-2">
    <textarea aria-label="Task title" rows={1} maxLength={TASK_LIMITS.title} value={value} onChange={(event) => setValue(event.currentTarget.value)}
      onFocus={() => setFocused(true)}
      onBlur={() => { setFocused(false); if (!conflict) commit(); }}
      onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
        if (event.key === "Escape" && value !== title) { event.preventDefault(); setValue(title); }
      }}
      className="block w-full resize-none rounded-lg bg-transparent px-1 py-0.5 text-[22px] font-semibold leading-[30px] outline-none [field-sizing:content] hover:bg-[var(--bg-hover)] focus:bg-[var(--bg-hover)]"
      style={tone.primary} />
    {conflict ? <ConflictChoice field="title" mine={value} theirs={conflict.title} busy={busy}
      onKeepMine={() => void save(value.trim() || conflict.title, conflict)}
      onUseTheirs={() => { setValue(conflict.title); setShown(conflict.title); clear(); }} /> : null}
  </div>;
}

export function DescriptionEditor({ description, onSave }: { description: string; onSave: TextSave }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(description);
  const [preview, setPreview] = useState(false);
  const [shown, setShown] = useState(description);
  const { conflict, busy, save, clear } = useConflict(onSave);
  if (description !== shown && !editing) { setShown(description); setValue(description); }
  if (!editing) {
    return <button type="button" onClick={() => setEditing(true)} aria-label="Edit description"
      className={`block w-full rounded-[14px] p-2 text-left hover:bg-[var(--bg-hover)] ${focusRing}`}>
      {description.trim()
        ? <div className={markdownClass} style={tone.primary}><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{description}</ReactMarkdown></div>
        : <span className="text-[14px]" style={tone.muted}>Add a description…</span>}
    </button>;
  }
  const close = () => { setEditing(false); setPreview(false); clear(); };
  const commit = async (base?: ProjectTask) => {
    if (!base && value === description) { close(); return; }
    // A failed save keeps the editor open, so the text is never lost.
    if (await save(value, base)) close();
  };
  const cancel = () => { setValue(description); close(); };
  return <div className="rounded-[14px] border p-2" style={{ ...tone.border, background: "var(--bg-sunken, var(--muted))" }}>
    <div role="group" aria-label="Description mode" className="mb-2 flex gap-1">
      {([false, true] as const).map((mode) => <button key={String(mode)} type="button" aria-pressed={preview === mode} onClick={() => setPreview(mode)}
        className={chipButtonClass} style={tone.primary}>{mode ? "Preview" : "Write"}</button>)}
    </div>
    {preview
      ? <div className={`${markdownClass} min-h-[120px] px-1`} style={tone.primary}>{value.trim() ? <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{value}</ReactMarkdown> : <span style={tone.muted}>Nothing to preview</span>}</div>
      : <textarea aria-label="Description" rows={8} maxLength={TASK_LIMITS.description} value={value} onChange={(event) => setValue(event.currentTarget.value)}
        ref={focusOnMount}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); if (!conflict) void commit(); }
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancel(); }
        }}
        placeholder="Markdown supported"
        className="block w-full resize-y bg-transparent px-1 font-mono text-[13px] leading-5 outline-none" style={tone.primary} />}
    {conflict ? <ConflictChoice field="description" mine={value} theirs={conflict.description} busy={busy}
      onKeepMine={() => void commit(conflict)}
      onUseTheirs={() => { setValue(conflict.description); close(); }} /> : <div className="mt-2 flex justify-end gap-2">
      <button type="button" className={chipButtonClass} style={tone.secondary} onClick={cancel}>Cancel</button>
      <button type="button" className={chipButtonClass} style={tone.primary} disabled={busy} onClick={() => void commit()}>{busy ? "Saving…" : "Save"}</button>
    </div>}
  </div>;
}
