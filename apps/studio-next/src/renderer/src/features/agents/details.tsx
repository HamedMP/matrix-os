import { ArrowLeft, ArrowRight, Terminal } from "lucide-react";
import type { WaitEdge } from "@matrix-os/contracts/agents-orchestration";
import { Button, Icon, InfoTip, Mascot3D, mascotFor, Pill, cx } from "@matrix-os/studio-ui";
import { leaseSeconds, minutesSince, short } from "./activity-model";
import type { ActivityEntry } from "./data";
import { agentsFixture } from "./data";
import { FIXTURE_EDGE_NOTES, FIXTURE_NODES, FIXTURE_SPACE, FIXTURE_STALL } from "./fixtures";

type Act = (entry: ActivityEntry, type: string, label: string) => void;

function Panel({ children, label }: { children: React.ReactNode; label: string }) {
  return <section aria-label={label} className="flex flex-col gap-4 rounded-lg border border-border-default bg-surface-base p-5">{children}</section>;
}

function Title({ children, pill, tip, meta }: { children: string; pill: { label: string; tone: "failed" | "needs-you" | "neutral" }; tip: string; meta?: string }) {
  return (
    <div className="flex items-center gap-2.5">
      <h2 className="m-0 text-[16px] leading-[23px] font-semibold text-text-primary">{children}</h2>
      <Pill tone={pill.tone}>{pill.label}</Pill>
      <InfoTip label={`About ${children}`}>{tip}</InfoTip>
      <span className="flex-1" />
      {meta ? <span className="type-small text-text-muted">{meta}</span> : null}
    </div>
  );
}

function Footer({ children, note, tip }: { children: React.ReactNode; note: string; tip: string }) {
  return (
    <div className="flex items-center gap-2">
      {children}
      <span className="flex-1" />
      <span className="type-small text-text-muted">{note}</span>
      <InfoTip label="More about this">{tip}</InfoTip>
    </div>
  );
}

const waitingFor = (edge: WaitEdge, now: Date) => (edge.startedAt ? `Waiting ${minutesSince(edge.startedAt, now)}m` : "Waiting");

/** 90.1 Deadlock cycle (3442:238352): the two agents, the edges between them, and how to break it. */
export function DeadlockDetail({ entry, edges, cycle, computerLabel, busy, onAct }: {
  entry: ActivityEntry; edges: readonly WaitEdge[]; cycle: WaitEdge[] | null; computerLabel(slot: string): string; busy: string | null; onAct: Act;
}) {
  const now = new Date();
  const fixture = agentsFixture() === "figma";
  const [forward, back] = cycle ?? [];
  const age = minutesSince(entry.item.createdAt, now);
  const note = (edge: WaitEdge) => (fixture ? FIXTURE_EDGE_NOTES[edge.id] : undefined);
  const nodeMeta = (name: string) => (fixture ? FIXTURE_NODES[name] : computerLabel(entry.slot));
  const involved = cycle ? edges.filter((edge) => cycle.some((part) => part.id === edge.id)) : [];
  const loading = (type: string) => busy === `${entry.item.id}:${type}`;
  return (
    <Panel label="Deadlock cycle">
      <Title pill={{ label: "Deadlock", tone: "failed" }} tip="Two agents each wait for the other. Neither can move until one wait ends." meta={`${fixture ? `${FIXTURE_SPACE} · ` : ""}${age}m ago`}>Deadlock cycle</Title>
      {forward && back ? (
        <div className="flex items-center justify-center gap-4 rounded-lg border border-status-failed bg-tint-failed p-5">
          <CycleNode name={forward.waiter.name} meta={nodeMeta(forward.waiter.name) ?? ""} waiting={waitingFor(forward, now)} />
          <div className="flex flex-col items-center gap-3">
            <EdgePill text={`${note(forward)?.long ?? "waits"} (${leaseSeconds(forward, now)}s)`} direction="right" />
            <EdgePill text={`${note(back)?.long ?? "waits"} (${leaseSeconds(back, now)}s)`} direction="left" />
          </div>
          <CycleNode name={back.waiter.name} meta={nodeMeta(back.waiter.name) ?? ""} waiting={waitingFor(back, now)} />
        </div>
      ) : (
        <p className="type-body m-0 text-text-muted">The cycle cleared while you were looking. {entry.item.preview}</p>
      )}
      {involved.length ? (
        <div className="flex flex-col gap-2.5 rounded-lg border border-border-default p-[15px]">
          <span className="type-small-medium text-text-muted">Active wait edges · {involved.length}</span>
          {involved.map((edge) => (
            <div key={edge.id} className="flex h-6 items-center gap-2.5">
              <span className="type-mono-13 text-text-primary">{edge.waiter.name} → {edge.target.name}</span>
              <span className="type-small text-text-muted">{edge.reason.replace("_", "-")}{note(edge) ? ` · ${note(edge)!.what}` : ""}</span>
              <span className="flex-1" />
              <span className="type-mono text-text-faint">lease {leaseSeconds(edge, now)}s</span>
              <Button size="sm" variant="outline" onClick={() => onAct(entry, "cancel_wait", "Cancel wait")}>Cancel wait</Button>
            </div>
          ))}
        </div>
      ) : null}
      <Footer note="Cancelling one wait breaks the cycle." tip="Cancel the newest wait first; the other agent carries on.">
        <Button size="sm" variant="primary" loading={loading("cancel_wait")} onClick={() => onAct(entry, "cancel_wait", "Cancel wait")}>{`Cancel ${short(back?.waiter.name ?? null)}'s wait`}</Button>
        <Button size="sm" loading={loading("stop")} onClick={() => onAct(entry, "stop", "Stop agent")}>{`Stop ${forward?.waiter.name ?? "agent"}`}</Button>
        <Button size="sm" variant="ghost" onClick={() => onAct(entry, "open", "Space tree")}>Space tree</Button>
      </Footer>
    </Panel>
  );
}

function CycleNode({ name, meta, waiting }: { name: string; meta: string; waiting: string }) {
  return (
    <div className="flex w-[200px] flex-col items-center gap-2 rounded-lg border border-border-default bg-surface-raised px-4 py-3.5">
      <Mascot3D name={mascotFor(name)} size={56} />
      <span className="type-body-strong text-text-primary">{name}</span>
      <span className="type-caption text-text-muted">{meta}</span>
      <Pill tone="failed">{waiting}</Pill>
    </div>
  );
}

function EdgePill({ text, direction }: { text: string; direction: "left" | "right" }) {
  return (
    <span className="type-caption-medium flex items-center gap-1.5 rounded-full border border-status-failed bg-surface-raised px-2.5 py-1.5 text-tint-text-failed">
      {direction === "left" ? <Icon icon={ArrowLeft} size={14} /> : null}
      {text}
      {direction === "right" ? <Icon icon={ArrowRight} size={14} /> : null}
    </span>
  );
}

/** 90.3 Stalled agent (3442:238748): watchdog signals, the last sampled screen, and nudge/interrupt. */
export function StalledDetail({ entry, computerLabel, edges, busy, onAct }: {
  entry: ActivityEntry; computerLabel: string; edges: readonly WaitEdge[]; busy: string | null; onAct: Act;
}) {
  const now = new Date();
  const fixture = agentsFixture() === "figma";
  const item = entry.item;
  const name = item.target.kind === "terminal" ? item.target.tabId : item.title;
  const age = minutesSince(item.createdAt, now);
  const since = new Date(item.createdAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const blocked = edges.find((edge) => edge.waiter.name === name);
  const loading = (type: string) => busy === `${item.id}:${type}`;
  return (
    <Panel label={`${name} stalled`}>
      <div className="flex items-center gap-3.5">
        <Mascot3D name="rabbit-paused" size={64} />
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex items-center gap-2">
            <h2 className="m-0 text-[16px] leading-[23px] font-semibold text-text-primary">{name}</h2>
            <Pill tone="needs-you">{`Stalled ${age}m`}</Pill>
            <InfoTip label="About stalled agents">No screen change for longer than the watchdog allows (10 min). It pings once, then waits for you.</InfoTip>
          </div>
          <span className="type-small text-text-muted">{[item.harness, computerLabel, fixture ? FIXTURE_STALL.path : null].filter(Boolean).join(" · ")}</span>
        </div>
      </div>
      <div className="grid grid-cols-3 gap-3">
        <Signal label="Last progress" value={`${fixture ? FIXTURE_STALL.lastProgress : since} (${age}m ago)`} tone="needs-you" />
        <Signal label="Screen hash" value={fixture ? FIXTURE_STALL.screen : "Not sampled"} />
        <Signal label="Wait graph" value={blocked ? `Waits for ${blocked.target.name}` : "None · not blocked"} />
      </div>
      <div className="flex flex-col gap-[3px] rounded-lg border border-border-default px-[17px] py-[15px]">
        <span className="type-mono flex items-center gap-2 text-text-muted"><Icon icon={Terminal} size={14} />Last output · {fixture ? FIXTURE_STALL.lastProgress : since}</span>
        {fixture ? FIXTURE_STALL.lines.map((line) => (
          <span key={line.text} className={cx("type-mono-13 whitespace-pre", line.kind === "cmd" ? "text-text-primary" : line.kind === "warn" ? "text-tint-text-needs-you" : "text-text-muted", line.kind === "note" && "type-mono")}>{line.text}</span>
        )) : <span className="type-mono-13 text-text-muted">{item.preview ?? "No screen sample yet."}</span>}
      </div>
      <Footer note="Re-pings once at 30m." tip="Nudge asks the agent for its status. Interrupt sends Ctrl-C.">
        <Button size="sm" variant="primary" loading={loading("nudge")} onClick={() => onAct(entry, "nudge", "Nudge")}>Nudge</Button>
        <Button size="sm" loading={loading("interrupt")} onClick={() => onAct(entry, "interrupt", "Interrupt")}>Interrupt</Button>
        <Button size="sm" variant="outline" onClick={() => onAct(entry, "open", "Open pane")}>Open pane</Button>
        <Button size="sm" variant="ghost" onClick={() => onAct(entry, "move", "Move")}>Move…</Button>
      </Footer>
    </Panel>
  );
}

function Signal({ label, value, tone }: { label: string; value: string; tone?: "needs-you" }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-border-default px-[15px] py-[13px]">
      <span className="type-small text-text-muted">{label}</span>
      <span className={cx("type-body-strong", tone === "needs-you" ? "text-tint-text-needs-you" : "text-text-primary")}>{value}</span>
    </div>
  );
}

/** Questions and permissions: the item, where it came from, and its fixed actions. */
export function GenericDetail({ entry, computerLabel, busy, onAct }: { entry: ActivityEntry; computerLabel: string; busy: string | null; onAct: Act }) {
  const item = entry.item;
  return (
    <Panel label={item.title}>
      <Title pill={{ label: "Needs you", tone: "needs-you" }} tip="Answer here or open the agent's pane to see the full context." meta={computerLabel}>{item.title}</Title>
      {item.preview ? <p className="type-body m-0 text-text-muted">{item.preview}</p> : null}
      <div className="flex items-center gap-2">
        {item.actions.map((action, index) => (
          <Button key={action.type} size="sm" variant={index === 0 ? "primary" : "secondary"} loading={busy === `${item.id}:${action.type}`} onClick={() => onAct(entry, action.type, action.label)}>{action.label}</Button>
        ))}
      </div>
    </Panel>
  );
}
