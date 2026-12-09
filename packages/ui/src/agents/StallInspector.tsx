import { Terminal } from "lucide-react";
import { createPortal } from "react-dom";
import { useEffect, useState } from "react";
import { WATCHDOG_STALL_MINUTES, type StallDetail } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsClient } from "./agents-client.js";
import { AgentsInfoTip } from "./AgentsInfoTip.js";
import { PILL_STYLE } from "./inbox-presentation.js";
import { Button } from "../Button.js";
import { border, muted } from "./agent-styles.js";
import { agoText, formatAge } from "./inbox-model.js";
import { useNow } from "./use-agents-inbox.js";
import { isStaleProgress } from "./nodes-model.js";

export function StallInspector({ client, itemId, title, subtitle, statusTarget }: {
  client: AgentsClient; itemId: string; title: string; subtitle: string; statusTarget?: HTMLElement | null;
}) {
  const [detail, setDetail] = useState<StallDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const now = useNow();
  useEffect(() => {
    const controller = new AbortController();
    client.inbox.stall(itemId, controller.signal).then(result => {
      if (!controller.signal.aborted) setDetail(result);
    }, (error: unknown) => {
      if (controller.signal.aborted) return;
      console.warn("[agents] stalled inspector unavailable:", error instanceof Error ? error.name : "unknown_error");
      setFailed(true);
    });
    return () => controller.abort();
  }, [client, itemId, attempt]);
  const age = detail ? formatAge(detail.lastProgressAt, now) : null;
  const header = <header className="flex items-center gap-3.5">
    <img alt="" width={64} height={64} src={new URL("./stalled-rabbit.webp", import.meta.url).href} />
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2"><h2 className="truncate text-base font-semibold">{title}</h2>
        <span className="rounded px-1.5 py-0.5 text-[11px] font-medium" style={PILL_STYLE.stalled}>Stalled{age && age !== "now" ? ` ${age}` : ""}</span>
        <AgentsInfoTip text={`The watchdog checks for progress after ${WATCHDOG_STALL_MINUTES} minutes without output.`} />
      </div>
      <p className="mt-1 truncate text-xs" style={muted}>{subtitle}</p>
    </div>
  </header>;
  if (failed) return <>{header}<div role="alert" className="flex items-center gap-2 text-xs">
    Watchdog details unavailable
    <Button tone="studio" variant="outline" size="sm" onClick={() => { setFailed(false); setAttempt(n => n + 1); }}>Retry</Button>
  </div></>;
  if (!detail) return <>{header}<p role="status" className="text-xs" style={muted}>Reading watchdog signals…</p></>;
  const last = new Date(detail.lastProgressAt);
  const time = last.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const signals = [
    ["Last progress", `${time} (${agoText(formatAge(detail.lastProgressAt, now))})`],
    ["Screen hash", { unknown: "Unavailable", unchanged: "Unchanged", changed: "Changed" }[detail.screenState]],
    ["Wait graph", detail.waits ? `${detail.waits} active ${detail.waits === 1 ? "wait" : "waits"}` : "None · not blocked"],
  ];
  return <>{header}
    {statusTarget && isStaleProgress(detail.lastProgressAt, now) && createPortal(
      <div role="group" aria-label="Last reported status" className="flex flex-col gap-2 rounded-[10px] border p-4 text-xs" style={border}>
        <div className="flex items-center gap-2">
          <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: PILL_STYLE.stalled.color }} />
          <strong>{title}</strong><span className="min-w-0 flex-1 truncate" style={muted}>{subtitle}</span>
          <span className="rounded px-1.5 py-0.5 font-medium" style={PILL_STYLE.stalled}>Stale · {age}</span>
        </div>
        <div className="flex items-center gap-1" style={muted}>
          <span>Watchdog threshold: {WATCHDOG_STALL_MINUTES} min without output.</span>
          <AgentsInfoTip text="The age shows when this agent last reported progress." />
        </div>
      </div>, statusTarget)}
    <dl className="grid gap-2 sm:grid-cols-3">
      {signals.map(([label, value]) => <div key={label} className="min-w-0 rounded-[10px] border px-3.5 py-3" style={border}>
        <dt className="text-xs" style={muted}>{label}</dt><dd className="mt-1 text-[13px] font-medium" style={label === "Last progress" ? { color: PILL_STYLE.stalled.color } : undefined}>{value}</dd>
      </div>)}
    </dl>
    <div className="rounded-[10px] border px-3.5 py-3" style={{ ...border, background: "var(--studio-surface-sunken, var(--muted))" }}>
      <p className="mb-1 flex items-center gap-2 text-xs" style={muted}><Terminal size={14} aria-hidden />Last output
        {detail.sampledAt && detail.snapshot !== null && <time dateTime={detail.sampledAt}> · sampled {new Date(detail.sampledAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</time>}
      </p>
      {detail.snapshot ? <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-xs">{detail.snapshot}</pre>
        : <p className="text-xs" style={muted}>{detail.snapshot === "" ? "The terminal screen was empty." : detail.screenState === "changed" ? "Output changed since the alert." : "No terminal snapshot available."}</p>}
      {detail.screenState === "unchanged" && age && age !== "now" && <p className="mt-2 font-mono text-xs" style={muted}>
        No progress for {age} · watchdog threshold {WATCHDOG_STALL_MINUTES}m
      </p>}
    </div>
  </>;
}
