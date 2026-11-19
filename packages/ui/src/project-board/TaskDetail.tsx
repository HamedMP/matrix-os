"use client";

import { Archive, ArchiveRestore, Link2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { taskKey } from "./board-model.js";
import { chipButtonClass, focusOnMount, focusRing, tone } from "./board-style.js";
import type { AttachableSession, ProjectBoardClient, TaskGitSummary, UpdateTaskInput } from "./client.js";
import { TaskDetailRail } from "./TaskDetailRail.js";
import { TaskSessionPane, TaskSessionTabs, type TaskDetailTab } from "./TaskSessions.js";
import { CommentComposer, TaskTimeline, markdownClass } from "./TaskTimeline.js";
import { useTaskDetail } from "./use-task-detail.js";
import type { BoardMember, BoardSettings, ProjectTask, TaskStatus } from "./types.js";

export interface TaskDetailProps {
  client: ProjectBoardClient;
  task: ProjectTask;
  allTasks: readonly ProjectTask[];
  members: readonly BoardMember[];
  settings: BoardSettings | null;
  keyPrefix: string;
  boardLabels: readonly string[];
  nowMs: number;
  onClose(): void;
  onOpenTask(task: ProjectTask): void;
  onUpdate(task: ProjectTask, input: UpdateTaskInput): Promise<unknown>;
  onStatusChange(task: ProjectTask, status: TaskStatus): void;
  run<T>(action: () => Promise<T>, failure: string): Promise<T | null>;
}

/**
 * Task detail as a sheet over the board: the board stays mounted underneath, so
 * it keeps its scroll position. Escape or a click on the scrim closes it.
 */
export function TaskDetail({ client, task, allTasks, members, settings, keyPrefix, boardLabels, nowMs, onClose, onOpenTask, onUpdate, onStatusChange, run }: TaskDetailProps) {
  const sheet = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<TaskDetailTab>("details");
  const [busy, setBusy] = useState(false);
  const [git, setGit] = useState<{ taskId: string; summary: TaskGitSummary } | null>(null);
  const detail = useTaskDetail(client, task.id);
  const key = taskKey(keyPrefix, task.number);
  const session = tab === "details" ? undefined : task.sessions.find((candidate) => candidate.ref === tab);

  useEffect(() => { sheet.current?.focus(); }, [task.id]);
  useEffect(() => {
    let live = true;
    client.getGitSummary(task.id).then((summary) => { if (live) setGit({ taskId: task.id, summary }); }, (error: unknown) => {
      console.warn("[project-board] git summary could not be loaded", error instanceof Error ? error.name : typeof error);
    });
    return () => { live = false; };
  }, [client, task.id, task.branch, task.revision]);

  const withBusy = async <T,>(action: () => Promise<T>, failure: string) => {
    setBusy(true);
    try {
      return await run(action, failure);
    } finally {
      setBusy(false);
    }
  };
  const start = async (kind: "chat" | "terminal") => {
    const started = await withBusy(() => client.startSession(task.id, { kind }), `Couldn't start the ${kind}. Try again.`);
    if (started) setTab(started.ref);
  };
  const attach = async (attachable: AttachableSession) => {
    const attached = await withBusy(() => client.attachSession(task.id, attachable), "Couldn't attach it. Try again.");
    if (attached) setTab(attached.ref);
  };
  const loadAttachable = useCallback(() => client.listAttachableSessions(), [client]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Menus portal outside the sheet and close themselves; only Escape from inside the sheet closes it.
    if (event.key !== "Escape" || event.defaultPrevented || !sheet.current?.contains(event.target as Node)) return;
    event.preventDefault();
    onClose();
  };

  return <div className="absolute inset-0 flex justify-end" style={{ zIndex: 1 }} data-slot="task-detail-layer">
    <button type="button" aria-label="Close task" tabIndex={-1} onClick={onClose} className="absolute inset-0 cursor-default"
      style={{ background: "rgba(0, 0, 0, 0.3)" }} />
    {/* react-doctor-disable-next-line react-doctor/prefer-html-dialog -- the sheet stays inside the Chats window; a modal <dialog> would cover the whole OS view */}
    <div ref={sheet} role="dialog" aria-modal="true" aria-label={`${key}: ${task.title}`} tabIndex={-1} onKeyDown={onKeyDown}
      className="relative flex h-full w-[min(980px,calc(100%-32px))] flex-col overflow-hidden rounded-l-[24px] border-l outline-none"
      style={{ ...tone.border, background: "var(--bg-app, var(--background))", boxShadow: "8px 0 24px rgba(0,0,0,0.12)" }}>
      <header className="flex shrink-0 items-center gap-2 px-5 pb-2 pt-4">
        <span className="font-mono text-[12.5px]" style={tone.muted}>{key}</span>
        {task.externalLink ? <a href={task.externalLink.url} target="_blank" rel="noreferrer noopener"
          className={`inline-flex items-center gap-1 rounded-md px-1 font-mono text-[12.5px] hover:bg-[var(--bg-hover)] ${focusRing}`} style={tone.muted}>
          <Link2 size={11} aria-hidden />{task.externalLink.key}
        </a> : null}
        {task.archivedAt ? <span className="rounded-md px-1.5 text-[11px]" style={{ background: "var(--bg-sunken, var(--muted))", ...tone.secondary }}>Archived</span> : null}
        <div className="ml-auto flex items-center gap-1">
          <button type="button" className={chipButtonClass} style={tone.secondary} disabled={busy}
            onClick={() => void withBusy(() => client.archiveTask(task.id, task.archivedAt === null), "Couldn't archive the task. Try again.")}>
            {task.archivedAt ? <><ArchiveRestore size={13} aria-hidden />Restore</> : <><Archive size={13} aria-hidden />Archive</>}
          </button>
          <button type="button" aria-label="Close task" onClick={onClose} className={`grid size-8 place-items-center rounded-lg hover:bg-[var(--bg-hover)] ${focusRing}`} style={tone.secondary}>
            <X size={16} aria-hidden />
          </button>
        </div>
      </header>
      <TitleEditor key={task.id} title={task.title} onSave={(title) => void onUpdate(task, { title })} />
      <TaskSessionTabs task={task} tab={session ? tab : "details"} onTabChange={setTab} onStart={(kind) => void start(kind)}
        loadAttachable={loadAttachable} onAttach={(attachable) => void attach(attachable)} busy={busy} />
      {session ? <TaskSessionPane task={task} session={session} taskLabel={key} /> : <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_280px] overflow-hidden max-[720px]:grid-cols-1 max-[720px]:overflow-y-auto">
        <div className="min-h-0 overflow-y-auto px-5 py-4">
          <DescriptionEditor key={task.id} description={task.description} onSave={(description) => void onUpdate(task, { description })} />
          <h3 className="mb-1 mt-6 text-[12px] font-medium" style={tone.muted}>Activity</h3>
          <TaskTimeline entries={detail.timeline} status={detail.status} members={members} nowMs={nowMs} onRetry={detail.retry} />
          <CommentComposer members={members} onSubmit={async (body) => Boolean(await run(() => client.addComment(task.id, body), "Couldn't post the comment. Try again."))} />
        </div>
        <div className="min-h-0 overflow-y-auto border-l px-3 py-4 max-[720px]:border-l-0 max-[720px]:border-t" style={tone.border}>
          <TaskDetailRail task={task} allTasks={allTasks} members={members} keyPrefix={keyPrefix} boardLabels={boardLabels}
            git={git?.taskId === task.id ? git.summary : null} linearConnected={settings?.linearConnected ?? false} busy={busy}
            onUpdate={(input) => void onUpdate(task, input)} onStatusChange={(status) => onStatusChange(task, status)} onOpenTask={onOpenTask}
            onCreatePullRequest={() => void withBusy(() => client.createPullRequest(task.id), "Couldn't open the pull request. Try again.")} />
        </div>
      </div>}
    </div>
  </div>;
}

function TitleEditor({ title, onSave }: { title: string; onSave(title: string): void }) {
  const [value, setValue] = useState(title);
  const [focused, setFocused] = useState(false);
  const [shown, setShown] = useState(title);
  // Follow edits from elsewhere, but never while the person is typing.
  if (title !== shown && !focused) { setShown(title); setValue(title); }
  const commit = () => {
    const trimmed = value.trim();
    if (!trimmed) { setValue(title); return; }
    if (trimmed !== title) onSave(trimmed);
  };
  return <div className="shrink-0 px-5 pb-2">
    <textarea aria-label="Task title" rows={1} maxLength={300} value={value} onChange={(event) => setValue(event.currentTarget.value)}
      onFocus={() => setFocused(true)}
      onBlur={() => { setFocused(false); commit(); }}
      onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
        if (event.key === "Escape" && value !== title) { event.preventDefault(); setValue(title); }
      }}
      className="block w-full resize-none rounded-lg bg-transparent px-1 py-0.5 text-[22px] font-semibold leading-[30px] outline-none [field-sizing:content] hover:bg-[var(--bg-hover)] focus:bg-[var(--bg-hover)]"
      style={tone.primary} />
  </div>;
}

function DescriptionEditor({ description, onSave }: { description: string; onSave(description: string): void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(description);
  const [preview, setPreview] = useState(false);
  const [shown, setShown] = useState(description);
  if (description !== shown && !editing) { setShown(description); setValue(description); }
  if (!editing) {
    return <button type="button" onClick={() => setEditing(true)} aria-label="Edit description"
      className={`block w-full rounded-[14px] p-2 text-left hover:bg-[var(--bg-hover)] ${focusRing}`}>
      {description.trim()
        ? <div className={markdownClass} style={tone.primary}><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{description}</ReactMarkdown></div>
        : <span className="text-[14px]" style={tone.muted}>Add a description…</span>}
    </button>;
  }
  const save = () => { if (value !== description) onSave(value); setEditing(false); setPreview(false); };
  return <div className="rounded-[14px] border p-2" style={{ ...tone.border, background: "var(--bg-sunken, var(--muted))" }}>
    <div role="group" aria-label="Description mode" className="mb-2 flex gap-1">
      {([false, true] as const).map((mode) => <button key={String(mode)} type="button" aria-pressed={preview === mode} onClick={() => setPreview(mode)}
        className={chipButtonClass} style={tone.primary}>{mode ? "Preview" : "Write"}</button>)}
    </div>
    {preview
      ? <div className={`${markdownClass} min-h-[120px] px-1`} style={tone.primary}>{value.trim() ? <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{value}</ReactMarkdown> : <span style={tone.muted}>Nothing to preview</span>}</div>
      : <textarea aria-label="Description" rows={8} maxLength={20_000} value={value} onChange={(event) => setValue(event.currentTarget.value)}
        ref={focusOnMount}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); save(); }
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setValue(description); setEditing(false); }
        }}
        placeholder="Markdown supported"
        className="block w-full resize-y bg-transparent px-1 font-mono text-[13px] leading-5 outline-none" style={tone.primary} />}
    <div className="mt-2 flex justify-end gap-2">
      <button type="button" className={chipButtonClass} style={tone.secondary} onClick={() => { setValue(description); setEditing(false); setPreview(false); }}>Cancel</button>
      <button type="button" className={chipButtonClass} style={tone.primary} onClick={save}>Save</button>
    </div>
  </div>;
}
