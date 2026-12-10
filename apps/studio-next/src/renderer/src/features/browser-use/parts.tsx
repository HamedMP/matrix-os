import type { BrowserRun, BrowserRunStep, BrowserViewClientFrame } from "@matrix-os/contracts/browser-runs";
import { CircleAlert, ExternalLink, Eye, Globe, ListTree, Lock, MousePointer2, Play, RotateCw, Square, Check, X as XIcon } from "lucide-react";
import { useRef, type KeyboardEvent, type MouseEvent, type ReactNode, type WheelEvent } from "react";
import { AgentMark, Button, cx, Icon, InfoTip, Kbd, Pill, Spinner } from "@matrix-os/studio-ui";
import { useClient } from "@/platform/client";
import { IS_MAC } from "@/platform/keys";
import { decide, runWrite, useRunBusy, type RunRef } from "./data";
import { useLiveView, type LiveState } from "./live";
import {
  actionVariant, actorAgent, approvalDecisions, approvalElementId, bannerCopy, cursorLabel, decisionLabel, displayRunUrl, formatMoney, RUN_ACTION_LABELS, runCopy, runWhere, stepTime,
  type RunAction,
} from "./model";

const ACTION_ICON: Partial<Record<RunAction, typeof Eye>> = {
  watch: Eye, take_control: MousePointer2, stop: Square, hand_back: Play, open: ExternalLink, steps: ListTree, retry: RotateCw,
};

/** Navigation actions the host decides (Watch, Review, Open in Browser, Steps, Retry); writes run here. */
export type RunNavigate = (action: RunAction, ref: RunRef) => void;

function useRunAction(ref: RunRef, navigate: RunNavigate) {
  const client = useClient();
  return (action: RunAction) => {
    if (action === "watch" || action === "review" || action === "open" || action === "steps" || action === "retry") navigate(action, ref);
    else if (action === "take_control") void runWrite(client, ref, action).then((ok) => { if (ok) navigate("watch", ref); });
    else void runWrite(client, ref, action);
  };
}

export function RunButtons({ refRun, actions, navigate, primary, className }: { refRun: RunRef; actions: readonly RunAction[]; navigate: RunNavigate; primary?: RunAction | null; className?: string }) {
  const act = useRunAction(refRun, navigate);
  const busy = useRunBusy(refRun.run.runId);
  return (
    <div className={cx("flex shrink-0 items-center gap-1.5", className)}>
      {actions.map((action, index) => {
        const variant = primary !== undefined ? (action === primary ? "primary" : "ghost") : actionVariant(refRun.run.state, action, index);
        return (
          <Button key={action} size="sm" variant={variant} icon={variant === "primary" && action !== "take_control" ? undefined : ACTION_ICON[action]} disabled={busy} onClick={() => act(action)}>
            {RUN_ACTION_LABELS[action]}
          </Button>
        );
      })}
    </div>
  );
}

/**
 * The live window: URL line, then the newest frame (or three calm placeholder tiles while no frame
 * has arrived, as the Figma card draws it). While the owner has control, clicks, wheel and keys go to
 * the agent's window.
 */
export function LiveWindow({ refRun, steps, height = 80, large = false }: { refRun: RunRef; steps?: readonly BrowserRunStep[]; height?: number; large?: boolean }) {
  const copy = runCopy(refRun.run);
  const { frameUrl, state, send } = useLiveView(refRun, copy.live);
  const url = displayRunUrl(refRun.run.url ?? refRun.run.result?.url ?? null);
  const owner = refRun.run.state === "owner_control";
  const label = steps ? cursorLabel(refRun.run, steps) : null;
  return (
    <div className="flex flex-col gap-2 rounded-[10px] bg-surface-sunken p-3">
      {url ? <span className="type-mono truncate text-text-muted">{url}</span> : null}
      {frameUrl ? (
        <LiveFrame src={frameUrl} owner={owner} send={send} large={large} />
      ) : large ? (
        <div className="relative flex flex-col items-center justify-center gap-1 rounded-md border border-border-default bg-surface-base" style={{ height }}>
          <span className="type-body-medium text-text-primary">{state === "connecting" ? "Connecting to the window…" : "No live picture from this computer"}</span>
          <span className="type-small text-text-muted">{owner ? "Its browser isn't streaming, so there's nothing to click here yet." : "The agent's actions on the right update as it works."}</span>
          {label ? <span className="type-caption-medium absolute bottom-3 rounded-full bg-status-info px-2 py-0.5 text-brand-on-accent">{label}</span> : null}
        </div>
      ) : (
        <div className="relative grid grid-cols-3 gap-2" style={{ height }}>
          {[0, 1, 2].map((index) => (
            <span key={index} aria-hidden className={cx("rounded-md border bg-surface-base", index === 1 && label ? "border-dashed border-status-info bg-tint-info" : "border-border-default")} />
          ))}
          {label ? <span className="type-caption-medium absolute right-[18%] -bottom-2 rounded-full bg-status-info px-2 py-0.5 text-brand-on-accent">{label}</span> : null}
          <LiveNote state={state} />
        </div>
      )}
    </div>
  );
}

function LiveNote({ state }: { state: LiveState }) {
  if (state !== "unavailable") return null;
  return (
    <span className="absolute top-1 right-1">
      <InfoTip label="About the live view">This computer isn't streaming its browser window, so the steps show what the agent does.</InfoTip>
    </span>
  );
}

function LiveFrame({ src, owner, send, large }: { src: string; owner: boolean; send(frame: BrowserViewClientFrame): void; large: boolean }) {
  const seq = useRef(0);
  const point = (event: MouseEvent<HTMLElement> | WheelEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)), y: Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)) };
  };
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!owner) return;
    const keys = ["Enter", "Tab", "Backspace", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"] as const;
    const named = keys.find((key) => key === event.key);
    if (named) { event.preventDefault(); send({ t: "key", key: named }); return; }
    if (event.key.length === 1 && !event.metaKey && !event.ctrlKey) { event.preventDefault(); send({ t: "text", text: event.key }); }
  };
  return (
    <div
      role={owner ? "application" : "img"}
      aria-label={owner ? "The agent's window, you have control" : "The agent's window, live"}
      tabIndex={owner ? 0 : -1}
      onClick={owner ? (event) => send({ t: "tap", seq: seq.current++, ...point(event) }) : undefined}
      onWheel={owner ? (event) => send({ t: "scroll", seq: seq.current++, ...point(event), dx: Math.max(-2000, Math.min(2000, event.deltaX)), dy: Math.max(-2000, Math.min(2000, event.deltaY)) }) : undefined}
      onKeyDown={onKey}
      className={cx("overflow-hidden rounded-md border bg-surface-base", owner ? "cursor-pointer border-status-info outline-none" : "border-border-default", large && "flex-1")}
    >
      <img src={src} alt="" className="block w-full select-none" draggable={false} />
    </div>
  );
}

/** One step row (84.1 steps column): thumbnail, verb, mono target, time, state mark. No thumbnail: 20.3's 32px row with a globe. */
export function StepRow({ step }: { step: BrowserRunStep }) {
  const hidden = step.state === "hidden";
  if (!step.thumbRef) {
    return (
      <li className="flex h-8 items-center gap-2.5">
        <Icon icon={hidden ? Lock : Globe} size={14} className="shrink-0 text-text-muted" />
        <span className="type-body-medium shrink-0 text-text-primary">{step.verb}</span>
        <span className="type-mono min-w-0 flex-1 truncate text-text-muted">{step.targetLabel}</span>
        <span className="type-caption shrink-0 text-text-faint">{stepTime(step)}</span>
        <StepMark state={step.state} />
      </li>
    );
  }
  return (
    <li className="flex items-center gap-3 py-1">
      <span aria-hidden className={cx("flex h-9 w-14 shrink-0 items-center justify-center rounded-md border border-border-default", hidden ? "bg-surface-hover" : "bg-surface-base")}>
        {hidden ? <Icon icon={Lock} size={12} className="text-text-muted" /> : null}
      </span>
      <span className="type-body-medium shrink-0 text-text-primary">{step.verb}</span>
      <span className="type-mono min-w-0 flex-1 truncate text-text-muted">{step.targetLabel}</span>
      <span className="type-caption shrink-0 text-text-faint">{stepTime(step)}</span>
      <StepMark state={step.state} />
    </li>
  );
}

const STEP_STATE_LABEL: Record<BrowserRunStep["state"], string> = { running: "running", done: "done", hidden: "hidden", needs_you: "waiting for you", failed: "failed" };

function StepMark({ state }: { state: BrowserRunStep["state"] }) {
  const glyph = state === "running" ? <Spinner size={12} />
    : state === "done" ? <Icon icon={Check} size={14} className="text-text-muted" />
      : state === "hidden" ? <Icon icon={Lock} size={12} className="text-text-muted" />
        : state === "needs_you" ? <Icon icon={CircleAlert} size={14} className="text-text-muted" />
          : <Icon icon={XIcon} size={14} className="text-status-failed" />;
  return <span className="flex w-3.5 shrink-0 justify-center">{glyph}<span className="sr-only">{STEP_STATE_LABEL[state]}</span></span>;
}

export function StepList({ steps, title = "Steps", empty }: { steps: readonly BrowserRunStep[]; title?: string; empty?: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-1">
      <span className="type-overline text-text-faint">{title}</span>
      {steps.length ? <ul className="m-0 flex list-none flex-col p-0">{steps.map((step) => <StepRow key={step.seq} step={step} />)}</ul> : <span className="type-small text-text-muted">{empty ?? "Steps show up as the agent works."}</span>}
    </section>
  );
}

/** Figma `Browser/Run card` (84.1, 84.6, 84.7, 84.8): one run in a chat or a list. */
export function RunCard({ refRun, navigate, steps }: { refRun: RunRef; navigate: RunNavigate; steps?: readonly BrowserRunStep[] }) {
  const { run } = refRun;
  const copy = runCopy(run);
  const touched = run.state === "done" ? run.result?.touched ?? [] : [];
  return (
    <article aria-label={run.title} className={cx("flex flex-col gap-3 rounded-[12px] border bg-surface-base p-3.5", copy.attention ? "border-status-needs-you" : "border-border-default")}>
      <header className="flex items-start gap-2.5">
        <Icon icon={Globe} size={16} className="mt-0.5 shrink-0 text-text-muted" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="type-body-medium truncate text-text-primary">{run.state === "first_use" ? "Allow browser access?" : run.title}</span>
          <span className="type-caption truncate text-text-muted">{run.state === "first_use" ? `${run.actorLabel} · ${run.computerName} · first use` : runWhere(run)}</span>
        </span>
        <Pill tone={copy.tone}>{copy.pill}</Pill>
      </header>
      {copy.live ? <LiveWindow refRun={refRun} {...(steps ? { steps } : {})} /> : null}
      <footer className="flex items-center gap-3">
        <span className="type-small min-w-0 flex-1 truncate text-text-muted">{copy.line}</span>
        <RunButtons refRun={refRun} actions={copy.actions} navigate={navigate} />
      </footer>
      {touched.length ? (
        <div className="type-small flex flex-wrap items-center gap-1.5 text-text-muted">
          Touched:
          {touched.map((site) => <span key={site.origin} className="type-caption rounded-[4px] bg-surface-sunken px-1.5 py-0.5 text-text-primary">{`${site.origin}${site.did ? ` · ${site.did}` : ""}`}</span>)}
        </div>
      ) : null}
    </article>
  );
}

/** Figma `Browser/Approval` (84.2, 84.3, 84.5): the risky step, its fields (secrets hidden) and the decisions. */
export function ApprovalCard({ refRun, navigate, compact = false }: { refRun: RunRef; navigate: RunNavigate; compact?: boolean }) {
  const client = useClient();
  const busy = useRunBusy(refRun.run.runId);
  const approval = refRun.run.approval;
  if (!approval) return null;
  const { decisions, chatGrant } = approvalDecisions(approval);
  const amount = approval.amountMinor !== undefined && approval.currency ? formatMoney(approval.amountMinor, approval.currency) : null;
  const shown = decisions.filter((decision) => decision !== "cancel");
  const handoff = refRun.run.state === "handoff";
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // ⌘↵ / Ctrl+↵ approves once, as the card's hint says (only while focus is inside the card).
    if (handoff || busy || event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || !shown[0]) return;
    event.preventDefault();
    void decide(client, refRun, shown[0]);
  };
  return (
    <article id={approvalElementId(refRun.run.runId)} tabIndex={-1} aria-label={approval.title} onKeyDown={onKeyDown} className="flex flex-col gap-3 rounded-[12px] border border-status-needs-you bg-surface-base p-3.5 outline-none focus-visible:ring-1 focus-visible:ring-ring">
      <header className="flex items-center gap-2">
        <span aria-hidden className="size-2 shrink-0 rounded-full bg-status-needs-you" />
        <span className="type-body-medium min-w-0 flex-1 truncate text-text-primary">{approval.title}</span>
        <Pill tone="needs-you">Needs you</Pill>
      </header>
      <div className="flex gap-3 rounded-[10px] bg-surface-sunken p-3">
        {compact ? null : <span aria-hidden className="h-[76px] w-[118px] shrink-0 rounded-md border border-border-default bg-surface-base" />}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="type-body-medium flex items-center gap-1.5 text-text-primary">
            <Icon icon={Globe} size={12} className="text-text-muted" />
            {`${approval.page ? `${approval.page} · ` : ""}${approval.origin}`}
          </span>
          {amount ? <span className="type-small text-text-primary">{amount}</span> : null}
          {(approval.fields ?? []).map((field) => (
            <span key={field.label} className="type-small grid grid-cols-[88px_1fr] gap-2">
              <span className="text-text-faint">{field.label}</span>
              <span className={cx("truncate", field.value === null ? "text-text-faint" : "text-text-primary", field.mono && "type-mono")}>{field.value ?? "hidden"}</span>
            </span>
          ))}
        </div>
      </div>
      {approval.why ? <span className="type-small text-text-muted">{`Reason: ${approval.why}`}</span> : null}
      <footer className="flex flex-wrap items-center gap-1.5">
        {handoff ? (
          <Button size="sm" variant="primary" icon={MousePointer2} disabled={busy} onClick={() => void runWrite(client, refRun, "take_control").then((ok) => { if (ok) navigate("watch", refRun); })}>Take control</Button>
        ) : shown.map((decision, index) => (
          <Button key={decision} size="sm" variant={index === 0 ? "primary" : "ghost"} disabled={busy} onClick={() => void decide(client, refRun, decision)}>{decisionLabel(decision, chatGrant)}</Button>
        ))}
        {handoff ? null : <Button size="sm" variant="ghost" icon={MousePointer2} disabled={busy} onClick={() => void runWrite(client, refRun, "take_control").then((ok) => { if (ok) navigate("watch", refRun); })}>Take control</Button>}
        {compact ? null : <span className="type-caption ml-auto text-text-faint">{`${refRun.run.computerName} · Agents profile`}</span>}
      </footer>
      {handoff ? null : <Kbd className="self-start">{IS_MAC ? "⌘↵" : "Ctrl+↵"}</Kbd>}
    </article>
  );
}

/** The control strip over a watched window (20.3 banner, 84.1 panel head, 84.4 "You have control"). */
export function ControlBanner({ refRun, navigate, wide = false, observing = false, onObserve }: { refRun: RunRef; navigate: RunNavigate; wide?: boolean; observing?: boolean; onObserve?(): void }) {
  const copy = bannerCopy(refRun.run, wide);
  const tone = copy.mode === "waiting" || copy.mode === "handoff" ? "bg-tint-needs-you text-tint-text-needs-you" : copy.mode === "ended" || copy.mode === "queued" ? "bg-surface-sunken text-text-muted" : "bg-tint-info text-tint-text-info";
  const actions = copy.actions.filter((action) => action !== "watch");
  return (
    <div className={cx("flex min-h-11 shrink-0 items-center gap-2 px-3 py-1.5", tone)}>
      {wide ? <AgentMark agent={actorAgent(refRun.run)} size={16} /> : null}
      <span className="type-small-medium min-w-0 flex-1">{copy.text}</span>
      {copy.mode === "agent" && onObserve ? (
        <button type="button" aria-pressed={observing} onClick={onObserve} className={cx("type-body-medium h-7 rounded-sm px-2 text-text-primary", observing ? "border-b-2 border-text-primary" : "hover:bg-surface-hover")}>Observe</button>
      ) : null}
      <RunButtons refRun={refRun} actions={actions} navigate={navigate} primary={copy.primary} />
    </div>
  );
}

export function RunLead({ run }: { run: BrowserRun }) {
  return <AgentMark agent={actorAgent(run)} size={16} label={run.actorLabel} />;
}

export type { BrowserRun };
