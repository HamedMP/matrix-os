"use client";

import { ExternalLink, FileText, Link as LinkIcon, MessageSquarePlus, SquareTerminal, TerminalSquare, MessageSquare } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { AttachableSession } from "./client.js";
import { BoardPicker } from "./BoardPicker.js";
import { agentStatusLabel } from "./board-format.js";
import { AgentStatusDot } from "./board-primitives.js";
import { chipButtonClass, focusRing, tone } from "./board-style.js";
import type { ProjectTask, TaskSession } from "./types.js";

export type TaskDetailTab = "details" | string;

/**
 * The task's chats and terminals as tabs next to Details, plus the three ways
 * to add one. Each tab is labelled with its agent status in words, not only colour.
 */
export function TaskSessionTabs({ task, tab, onTabChange, onStart, loadAttachable, onAttach, busy }: {
  task: ProjectTask;
  tab: TaskDetailTab;
  onTabChange(tab: TaskDetailTab): void;
  onStart(kind: "chat" | "terminal"): void;
  loadAttachable(): Promise<readonly AttachableSession[]>;
  onAttach(session: AttachableSession): void;
  busy: boolean;
}) {
  const [attachable, setAttachable] = useState<readonly AttachableSession[]>([]);
  const sessionCount = task.sessions.length;
  useEffect(() => {
    let live = true;
    loadAttachable().then((sessions) => { if (live) setAttachable(sessions); }, (error: unknown) => {
      console.warn("[project-board] attachable sessions could not be loaded", error instanceof Error ? error.name : typeof error);
    });
    return () => { live = false; };
  }, [loadAttachable, sessionCount]);

  const tabClass = `flex h-8 max-w-[14rem] shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[13px] hover:bg-[var(--bg-hover)] aria-selected:bg-[var(--bg-hover)] aria-selected:font-medium ${focusRing}`;
  // Labels show when the sheet is wide; narrow sheets keep icon buttons with the same accessible names.
  const label = "hidden @3xl:inline";
  return <div className="@container flex items-center gap-2 border-b px-5 py-1.5" style={tone.border}>
    <div role="tablist" aria-label="Task views" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
      <button type="button" role="tab" aria-selected={tab === "details"} onClick={() => onTabChange("details")} className={tabClass} style={tone.primary}>
        <FileText size={13} aria-hidden />Details
      </button>
      {task.sessions.map((session) => <button key={session.ref} type="button" role="tab" aria-selected={tab === session.ref}
        onClick={() => onTabChange(session.ref)} className={tabClass} style={tone.primary} title={session.title}
        aria-label={`${session.title}, ${session.kind}, agent ${agentStatusLabel(session.agentStatus).toLowerCase()}`}>
        {session.kind === "chat" ? <MessageSquare size={13} aria-hidden /> : <SquareTerminal size={13} aria-hidden />}
        <span className="truncate">{session.title}</span>
        <AgentStatusDot status={session.agentStatus} />
      </button>)}
    </div>
    <div className="flex shrink-0 items-center gap-0.5 border-l pl-2" style={tone.border}>
      <button type="button" className={chipButtonClass} style={tone.secondary} disabled={busy} onClick={() => onStart("chat")} aria-label="Start chat" title="Start chat">
        <MessageSquarePlus size={14} aria-hidden /><span className={label}>Start chat</span>
      </button>
      <button type="button" className={chipButtonClass} style={tone.secondary} disabled={busy} onClick={() => onStart("terminal")} aria-label="Start terminal" title="Start terminal">
        <TerminalSquare size={14} aria-hidden /><span className={label}>Start terminal</span>
      </button>
      <BoardPicker label="Attach existing" value="" align="end" emptyText="No unattached chats or terminals"
        options={attachable.map((session) => ({ value: session.ref, label: session.title,
          icon: session.kind === "chat" ? <MessageSquare size={13} aria-hidden /> : <SquareTerminal size={13} aria-hidden /> }))}
        onChange={(ref) => { const session = attachable.find((candidate) => candidate.ref === ref); if (session) onAttach(session); }}
        trigger={<><LinkIcon size={14} aria-hidden /><span className={label}>Attach existing</span></>}
        triggerClassName={chipButtonClass} />
    </div>
  </div>;
}

const PROTOTYPE_NOTE = "Prototype placeholder — the real Chat or Terminal renders here, using the same components as everywhere else.";

/** A clearly-labelled stand-in for the session's Chat or Terminal. */
export function TaskSessionPane({ task, session, taskLabel }: { task: ProjectTask; session: TaskSession; taskLabel: string }) {
  return <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4" data-slot="task-session-placeholder">
    <div className="flex items-center gap-2 rounded-[12px] border border-dashed px-3 py-2 text-[12.5px]" style={{ ...tone.border, ...tone.secondary }}>
      <span className="font-semibold" style={tone.primary}>Prototype</span>{PROTOTYPE_NOTE}
    </div>
    <div className="flex min-w-0 items-center gap-2 text-[13px]" style={tone.secondary}>
      <AgentStatusDot status={session.agentStatus} />
      <span className="min-w-0 truncate font-medium" style={tone.primary}>{session.title}</span>
      <span className="shrink-0">· {session.harness ?? (session.kind === "chat" ? "Chat" : "Terminal")} · agent {agentStatusLabel(session.agentStatus).toLowerCase()}</span>
      {session.role === "main" ? <span className="rounded-md px-1.5 text-[11px]" style={{ background: "var(--bg-sunken, var(--muted))" }}>main</span> : null}
      <button type="button" disabled title="Opens in the normal Chat or Terminal window once wired" className={`${chipButtonClass} ml-auto opacity-60`} style={tone.secondary}>
        <ExternalLink size={13} aria-hidden />Open in window
      </button>
    </div>
    {session.kind === "chat" ? <MockChat task={task} session={session} taskLabel={taskLabel} /> : <MockTerminal task={task} session={session} />}
  </div>;
}

function Bubble({ from, children }: { from: "you" | "agent"; children: ReactNode }) {
  return <div className={`max-w-[85%] rounded-[18px] px-3.5 py-2 text-[14px] leading-5 ${from === "you" ? "self-end" : "self-start"}`}
    style={from === "you" ? { background: "var(--bg-sunken, var(--muted))", ...tone.primary } : { ...tone.primary }}>{children}</div>;
}

function MockChat({ task, session, taskLabel }: { task: ProjectTask; session: TaskSession; taskLabel: string }) {
  return <div className="flex flex-col gap-2" aria-label="Mock chat transcript">
    <Bubble from="you"><span className="font-mono text-[12.5px]">{taskLabel}</span> {task.title}{task.description ? <><br /><span style={tone.secondary}>{task.description.split("\n")[0]}</span></> : null}</Bubble>
    <Bubble from="agent">I&apos;ll start in <code className="font-mono text-[12.5px]">{task.branch ?? "the project folder"}</code>. Reading the related files first.</Bubble>
    {session.agentStatus === "working" ? <Bubble from="agent"><span className="motion-safe:animate-pulse" style={tone.muted}>Working…</span></Bubble> : null}
    {session.agentStatus === "blocked" ? <div className="self-start rounded-[16px] border px-3.5 py-2.5 text-[13.5px]" style={{ borderColor: "var(--warning)", ...tone.primary }}>
      <p className="font-medium">Approval needed</p>
      <p className="mt-0.5" style={tone.secondary}>Run <code className="font-mono">pnpm install --frozen-lockfile</code>?</p>
      <div className="mt-2 flex gap-2"><button type="button" disabled className={chipButtonClass}>Approve</button><button type="button" disabled className={chipButtonClass}>Deny</button></div>
    </div> : null}
    {session.agentStatus === "done" ? <Bubble from="agent">Done. Tests pass and the branch is pushed. Want me to open a pull request?</Bubble> : null}
    {session.agentStatus === "error" ? <Bubble from="agent"><span style={{ color: "var(--destructive-text, var(--destructive))" }}>The run stopped with an error. Retry from the Chat.</span></Bubble> : null}
  </div>;
}

function MockTerminal({ task, session }: { task: ProjectTask; session: TaskSession }) {
  const cwd = task.branch ? `~/projects/prototype/.worktrees/${task.branch.replace(/^task\//, "")}` : "~/projects/prototype";
  const lines = [
    `$ cd ${cwd}`,
    `$ git status --short`,
    " M packages/gateway/src/project-tasks/database.ts",
    "?? packages/gateway/src/project-tasks/migrations/003-activity.ts",
    session.agentStatus === "error" ? "$ pnpm exec vitest run tests/gateway/project-tasks\n  FAIL  2 tests failed" : "$ pnpm exec vitest run tests/gateway/project-tasks\n  ✓ 41 tests passed",
    "$ ▍",
  ];
  return <pre aria-label="Mock terminal output" className="overflow-x-auto rounded-[14px] p-3 font-mono text-[12.5px] leading-[19px]"
    style={{ background: "var(--bg-sunken, var(--muted))", ...tone.primary }}>{lines.join("\n")}</pre>;
}
