import { FileText, Mail, MessageSquare } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { BrainBacklink, BrainBacklinks, BrainNote } from "@matrix-os/contracts/brain";
import type { SurfaceProps } from "@/platform/feature";
import { useClient } from "@/platform/client";
import { notify } from "@/platform/notifications";
import { shellContext } from "@/platform/shell-context";
import { useWorkspace } from "@/platform/workspace";
import { Button, ErrorBanner, Icon, Pill } from "@matrix-os/studio-ui";
import { openAsk, openNote } from "./actions";
import { brainApi, BrainApiError } from "./api";
import { breadcrumb, editedAgo, parseMarkdown, titleFor, toggleTask } from "./markdown";
import { MarkdownView } from "./MarkdownView";

const TEXT_MAX = 2000;

/**
 * Brain note (A1 `3158:149730`): breadcrumb header with Ask about this note, the rendered note with
 * live task checks, Edit for the Markdown source (⌘S saves, conflicts keep your text), and Backlinks
 * with unlinked mentions on the right.
 */
export function NoteSurface({ tab, active }: SurfaceProps) {
  const path = String(tab.params.path ?? "");
  const client = useClient();
  const ctx = () => shellContext(client);
  const [note, setNote] = useState<BrainNote | null>(null);
  const [failed, setFailed] = useState<number | null>(null);
  const [links, setLinks] = useState<BrainBacklinks | null>(null);
  const [editing, setEditing] = useState(tab.params.edit === true);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<BrainNote | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);

  const load = useCallback(async () => {
    try {
      const next = await brainApi.note(path);
      setNote(next);
      setFailed(null);
      brainApi.backlinks(path).then(setLinks, (error: unknown) => {
        console.warn("[brain] backlinks failed", error instanceof Error ? error.message : "unknown");
        setLinks(null);
      });
      return next;
    } catch (error: unknown) {
      setFailed(error instanceof BrainApiError ? error.status : 0);
      return null;
    }
  }, [path]);

  // Reload when the tab comes back or editing ends; never under the owner's draft, except the first read.
  const loaded = useRef(false);
  useEffect(() => {
    if (active && (!editing || !loaded.current)) void load().then((next) => { if (next) loaded.current = true; });
  }, [active, editing, load]);
  // A note made from New note opens straight into its source.
  const openedForEdit = useRef(tab.params.edit === true);
  useEffect(() => {
    if (note && openedForEdit.current) { openedForEdit.current = false; setDraft(note.content); }
  }, [note]);
  const startEdit = (content: string) => { setDraft(content); setEditing(true); };

  const write = async (content: string, base: BrainNote): Promise<boolean> => {
    setSaving(true);
    try {
      const saved = await brainApi.save(base.path, content, base.etag);
      setNote({ ...base, content, etag: saved.etag, updatedAt: saved.updatedAt });
      setConflict(null);
      return true;
    } catch (error: unknown) {
      if (error instanceof BrainApiError && error.status === 409) {
        // Keep the owner's text on screen; they choose to load the newer version.
        setConflict(error.current);
      } else {
        notify({ id: "brain-save", tone: "error", title: "Note not saved", body: "Your text is still here. Try again." });
      }
      return false;
    } finally {
      setSaving(false);
    }
  };

  const saveDraft = async () => {
    if (!note) return;
    if (draft === note.content) { setEditing(false); return; }
    if (await write(draft, note)) {
      setEditing(false);
      useWorkspace.getState().updateTab(tab.id, { params: { ...tab.params, edit: false } });
    }
  };

  const onToggleTask = async (line: number) => {
    if (!note || saving) return;
    const next = toggleTask(note.content, line);
    setNote({ ...note, content: next });
    if (!(await write(next, note))) setNote(note);
  };

  const onWikilink = async (target: string) => {
    try {
      const result = await brainApi.search(target);
      const hit = result.groups.flatMap((group) => group.results).find((item) => item.type === "note" && item.path && item.title.toLowerCase() === target.toLowerCase());
      if (hit?.path) openNote(ctx(), hit.path);
      else notify({ id: "brain-link", tone: "info", title: `No note named “${target.slice(0, 60)}” yet` });
    } catch (error: unknown) {
      console.warn("[brain] link lookup failed", error instanceof Error ? error.message : "unknown");
      notify({ id: "brain-link", tone: "error", title: "Couldn’t follow that link" });
    }
  };

  const linkAll = async () => {
    if (!links) return;
    let linked = 0;
    for (const mention of links.unlinked) {
      try {
        const source = await brainApi.note(mention.path);
        await brainApi.linkMentions(mention.path, path, source.etag);
        linked += 1;
      } catch (error: unknown) {
        console.warn("[brain] link mentions failed", error instanceof Error ? error.message : "unknown");
      }
    }
    notify({ id: "brain-link-all", tone: linked === links.unlinked.length ? "success" : "warning", title: `Linked ${linked} of ${links.unlinked.length}` });
    void load();
  };

  if (failed !== null && !note) {
    return (
      <div className="flex flex-1 items-start p-5">
        <ErrorBanner message={failed === 404 ? "This note isn’t in the vault anymore." : "This note didn’t load."} action={<Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>} />
      </div>
    );
  }
  if (!note) return <div className="flex-1 bg-surface-base" aria-busy />;

  const { title, body } = titleFor(note.path, parseMarkdown(note.content));
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-surface-base">
      <header className="flex h-12 shrink-0 items-center gap-2.5 border-b border-border-default pr-3 pl-5">
        <span className="type-body-medium truncate text-text-primary">{breadcrumb(note.path)}</span>
        <span className="type-small shrink-0 text-text-muted">Edited {editedAgo(note.updatedAt)} · Markdown</span>
        <span className="min-w-0 flex-1" />
        {editing ? (
          <>
            <Button size="sm" variant="ghost" onClick={() => { setEditing(false); setConflict(null); }}>Cancel</Button>
            <Button size="sm" variant="primary" loading={saving} onClick={() => void saveDraft()}>Save</Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="outline" onClick={() => openAsk(ctx(), "", note.path)}>Ask about this note</Button>
            <Button size="sm" variant="ghost" onClick={() => startEdit(note.content)}>Edit</Button>
          </>
        )}
      </header>
      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-y-auto">
          <article className="mx-auto flex max-w-[760px] flex-col gap-4 px-12 pt-8 pb-16">
            {conflict ? (
              <ErrorBanner
                message="This note changed somewhere else. Your text is kept."
                action={<Button size="sm" variant="outline" onClick={() => { setNote(conflict); setDraft(conflict.content); setConflict(null); }}>Load theirs</Button>}
              />
            ) : null}
            {editing ? (
              <textarea
                ref={editor}
                autoFocus
                aria-label="Note source"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") { event.preventDefault(); void saveDraft(); }
                  if (event.key === "Escape") { event.preventDefault(); setEditing(false); }
                }}
                spellCheck
                className="type-mono-13 min-h-[480px] w-full resize-none rounded-md border border-border-default bg-surface-base p-3 text-text-primary outline-none focus:border-ring"
              />
            ) : (
              <>
                <h1 className="text-[28px] leading-9 font-medium tracking-[-0.2px] text-text-primary">{title}</h1>
                <MarkdownView blocks={body} onWikilink={(target) => void onWikilink(target)} onToggleTask={(line) => void onToggleTask(line)} />
              </>
            )}
          </article>
        </div>
        <aside aria-label="Backlinks" className="flex w-[320px] shrink-0 flex-col gap-2.5 overflow-y-auto border-l border-border-default p-3.5">
          <PanelHeading label="Backlinks" count={links?.linked.length} />
          {links?.linked.length ? links.linked.map((link) => <LinkCard key={link.path} link={link} onOpen={() => openNote(ctx(), link.path)} />) : (
            <span className="type-small text-text-muted">{links ? "No notes link here yet." : " "}</span>
          )}
          {links?.unlinked.length ? (
            <>
              <PanelHeading label="Unlinked mentions" count={links.unlinked.length} />
              {links.unlinked.map((link) => <LinkCard key={link.path} link={link} onOpen={() => openNote(ctx(), link.path)} />)}
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => void linkAll()}>Link all</Button>
                <Button size="sm" variant="ghost" onClick={() => setLinks({ ...links, unlinked: [] })}>Dismiss</Button>
              </div>
            </>
          ) : null}
        </aside>
      </div>
    </div>
  );
}

function PanelHeading({ label, count }: { label: string; count?: number }) {
  return (
    <div className="flex items-center gap-2 pt-1">
      <span className="type-body-strong text-text-primary">{label}</span>
      {count ? <span className="type-caption text-text-muted">{count}</span> : null}
    </div>
  );
}

function iconFor(path: string) {
  if (path.startsWith("Chat")) return MessageSquare;
  if (path.startsWith("Mail")) return Mail;
  return FileText;
}

/** Backlink card (A1 right column): source breadcrumb, then the sentence that mentions this note. */
function LinkCard({ link, onOpen }: { link: BrainBacklink; onOpen(): void }) {
  const text = link.snippet.text.slice(0, TEXT_MAX);
  return (
    <button type="button" onClick={onOpen} className="flex flex-col gap-1.5 rounded-lg border border-border-default bg-surface-base p-3 text-left hover:bg-surface-hover">
      <span className="flex items-center gap-2">
        <Icon icon={iconFor(link.path)} size={14} className="text-text-muted" />
        <span className="type-small-medium truncate text-text-primary">{breadcrumb(link.path)}</span>
        {link.mentions > 1 ? <Pill>{link.mentions}</Pill> : null}
      </span>
      <span className="type-small line-clamp-3 text-text-muted">
        <Highlighted text={text} highlights={link.snippet.highlights} />
      </span>
    </button>
  );
}

/** Snippet text with [start, end) ranges in the accent colour; plain text only. */
export function Highlighted({ text, highlights }: { text: string; highlights: ReadonlyArray<readonly [number, number]> }) {
  const parts: Array<{ text: string; hit: boolean }> = [];
  let at = 0;
  for (const [start, end] of [...highlights].sort((a, b) => a[0] - b[0])) {
    if (start < at || start >= text.length) continue;
    if (start > at) parts.push({ text: text.slice(at, start), hit: false });
    parts.push({ text: text.slice(start, Math.min(end, text.length)), hit: true });
    at = Math.min(end, text.length);
  }
  if (at < text.length) parts.push({ text: text.slice(at), hit: false });
  return <>{parts.map((part, index) => (part.hit ? <span key={index} className="text-brand-accent">{part.text}</span> : <span key={index}>{part.text}</span>))}</>;
}
