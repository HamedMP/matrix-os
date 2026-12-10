import { useEffect, useRef, useState, type ComponentProps } from "react";
import * as Collapsible from "@radix-ui/react-collapsible";
import { ChevronDown } from "lucide-react";
import type { BrowserRunsClient } from "@matrix-os/client";
import { ACTIVE_BROWSER_RUN_STATES, type BrowserRun } from "@matrix-os/contracts/browser-runs";
import { SectionStaleBanner } from "../studio-section/SectionStates.js";
import { useSectionResource } from "../studio-section/use-section-resource.js";
import { ApprovalCard } from "./ApprovalCard.js";
import { OverlayBrowserRun } from "./HandoffSurfaces.js";
import { RunCard } from "./RunCard.js";
import { resolveBrowserRetryTurn, type ChatBrowserRetry } from "./chat-run-retry.js";
import { hasActiveRun, runWorkDisclosure, type RunCardAction } from "./run-copy.js";
import { StepList } from "./StepList.js";
import { showRunInAgentPanel } from "./run-focus.js";
import { studioHost } from "../studio/registry/studio-host.js";
import { BROWSER_RUNS_REFRESH_MS, useLiveRefresh, useRefreshHealth } from "./use-live-refresh.js";
import { useRunActions, type RunActions } from "./use-run-actions.js";

/** Most browser runs one Chat shows inline; older ones stay in Activity. */
export const MAX_CHAT_BROWSER_RUNS = 20;

export interface ChatBrowserRunsProps {
  client: BrowserRunsClient;
  chatId: string;
  variant?: "thread" | "overlay";
  /** Watch / Steps: the host's route to this run (Studio: Browser runs tab; Web Desktop: its window). Absent hides them. */
  onWatch?: (run: BrowserRun) => void;
  /** Open in Browser: promote the page to a Browser tab. */
  onOpenInBrowser?: (url: string, run: BrowserRun) => void;
  /** First-use hint link: Settings › Browser. */
  onOpenSettings?: () => void;
  /** Latest attempt and its admission action from the same Chat host. */
  retry?: ChatBrowserRetry;
  /** Opens the window the run drives after Take control. Without it Take control is hidden, never a dead end. */
  onOpenRunWindow?: (run: BrowserRun) => void;
  refreshMs?: number;
}

/** "Done" result panel (84.6): the last four steps beside the result screenshot and its heading. */
function RunResult({ client, run }: { client: BrowserRunsClient; run: BrowserRun }) {
  const steps = useSectionResource((signal) => client.steps({ runId: run.runId }, { signal }), `steps:${run.runId}:${run.stepCount}`);
  const result = run.result;
  if (!result?.headline) return null;
  const atStep = result.atStep ? steps.data?.steps.find((step) => step.seq === result.atStep) : undefined;
  const at = run.endedAt ? new Date(run.endedAt).toLocaleTimeString("en-GB", { hour12: false }) : null;
  return (
    <section className="bu-result ph-no-capture" aria-label="Result" data-testid="browser-run-result">
      <StepList steps={steps.data?.steps ?? []} last={4} label="Last steps" />
      <div className="bu-result-side">
        <div className="bu-result-shot">
          <strong>{result.headline}</strong>
          {result.detail ? <span className="bu-caption">{result.detail}</span> : null}
        </div>
        {atStep ? <span className="bu-caption">Step {atStep.seq} · {atStep.targetLabel.split(" · ")[0]}{at ? ` · ${at}` : ""}</span> : null}
      </div>
    </section>
  );
}

function Touched({ run }: { run: BrowserRun }) {
  const touched = run.result?.touched ?? [];
  if (touched.length === 0) return null;
  return (
    <div className="bu-touched">
      <span>Touched:</span>
      {touched.map((site) => <span key={site.origin} className="bu-chip">{site.did ? `${site.origin} · ${site.did}` : site.origin}</span>)}
    </div>
  );
}

function useNowMs(ticking: boolean): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return undefined;
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return nowMs;
}

function ThreadRun({ client, run, actions, onAction, onOpenSettings, omit, retry, canTakeControl }: {
  client: BrowserRunsClient; run: BrowserRun; actions: RunActions; onAction: (action: RunCardAction, run: BrowserRun) => void;
  onOpenSettings?: () => void; omit: readonly RunCardAction[]; retry?: ComponentProps<typeof RunCard>["retry"]; canTakeControl: boolean;
}) {
  const approvalRef = useRef<HTMLElement>(null);
  const busy = actions.isBusy(run.runId);
  const nowMs = useNowMs(run.state === "browsing");
  const workLabel = runWorkDisclosure(run, nowMs);
  const handle = (action: RunCardAction, target: BrowserRun) => {
    if (action === "review") {
      // Figma 84.3: the right panel's Agent browser tab on this run, and the approval right here.
      showRunInAgentPanel(target.runId);
      studioHost.host.openRightPanel?.("agent-browser");
      approvalRef.current?.focus();
    } else onAction(action, target);
  };
  const body = (
    <>
      {run.state === "done" ? <RunResult client={client} run={run} /> : null}
      <RunCard run={run} busy={busy} retry={retry} onAction={handle} omit={omit} canTakeControl={canTakeControl} />
      {run.state === "done" ? <Touched run={run} /> : null}
      {run.state === "first_use" ? (
        <p className="bu-caption bu-first-use-note">
          Change anytime in{" "}
          {onOpenSettings ? (
            <button type="button" className="bu-inline-link" onClick={onOpenSettings}>Settings › Browser</button>
          ) : (
            "Settings › Browser"
          )}
          .
        </p>
      ) : null}
      {run.state === "waiting_approval" && run.approval ? (
        // Keyed by approval: a new request under a focused card remounts it, so ⌘↵ never answers it unread.
        <ApprovalCard key={run.approval.approvalId} ref={approvalRef} approval={run.approval} computerName={run.computerName} busy={busy}
          onDecide={(decision) => actions.decide(run, decision)} onTakeControl={canTakeControl ? () => actions.run("take_control", run) : undefined} />
      ) : null}
    </>
  );
  if (!workLabel) return body;
  return (
    <Collapsible.Root defaultOpen className="bu-work">
      <Collapsible.Trigger type="button" className="bu-work-trigger">
        <ChevronDown className="bu-work-chevron" aria-hidden strokeWidth={1.75} />
        <span>{workLabel}</span>
      </Collapsible.Trigger>
      <Collapsible.Content className="bu-work-content">{body}</Collapsible.Content>
    </Collapsible.Root>
  );
}

/**
 * The Chat mount for agent browser use (84.1–84.8, WS-5 thread, WS-9 content). Renders this Chat's runs in
 * start order: the run card, the approval card under a run that waits on the owner, the result panel and
 * "Touched" chips when a run finishes, and the first-use hint. Mounted after the turns; renders nothing
 * when the Chat never browsed.
 */
export function ChatBrowserRuns({
  client, chatId, variant = "thread", onWatch, onOpenInBrowser, onOpenSettings, retry, onOpenRunWindow, refreshMs = BROWSER_RUNS_REFRESH_MS,
}: ChatBrowserRunsProps) {
  const runs = useSectionResource((signal) => client.list({ chatId, limit: MAX_CHAT_BROWSER_RUNS }, { signal }), `chat-runs:${chatId}`);
  const health = useRefreshHealth(runs.status, refreshMs);
  const canTakeControl = Boolean(onOpenRunWindow);
  const retryPending = useRef(false);
  const [retryState, setRetryState] = useState<{ runId: string; status: "pending" | "failed" }>();
  const retryRun = async (run: BrowserRun) => {
    const turnId = resolveBrowserRetryTurn(run, retry?.target);
    if (!retry || !turnId || retry.target.busy || retryPending.current) return;
    retryPending.current = true;
    setRetryState({ runId: run.runId, status: "pending" });
    try {
      if (await retry.start(turnId)) {
        setRetryState(undefined);
        runs.reload();
      } else {
        setRetryState({ runId: run.runId, status: "failed" });
      }
    } catch (error: unknown) {
      console.warn("[browser-runs] Retry failed:", error instanceof Error ? error.name : "UnknownError");
      setRetryState({ runId: run.runId, status: "failed" });
    } finally {
      retryPending.current = false;
    }
  };
  const actions = useRunActions(client, runs.reload, (action, run) => {
    const url = run.result?.url ?? run.url;
    if (action === "open" && url) onOpenInBrowser?.(url, run);
    else if (action === "watch" || action === "steps") onWatch?.(run);
    else if (action === "retry") void retryRun(run);
  }, { openRunWindow: onOpenRunWindow });
  const omit: RunCardAction[] = [
    ...(onWatch ? [] : (["watch", "steps"] as const)), ...(onOpenInBrowser ? [] : (["open"] as const)),
  ];
  const list = (runs.data?.runs ?? []).filter((run) => variant !== "overlay" ||
    (run.actor.kind === "matrix_rabbit" && run.actor.chatId === chatId)).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
  // An idle overlay only checks for a new task every 15s. Active runs use the normal 3s cadence.
  const active = hasActiveRun(list);
  const interval = variant === "overlay" && !active ? health.intervalMs * 5 : health.intervalMs;
  useLiveRefresh(variant === "overlay" ? runs.status !== "loading" : active || health.failing || Boolean(retry?.target.busy), runs.reload, interval);
  // Figma 84.1: the right panel's Agent browser tab follows the run this Chat shows (its newest active one), the
  // same request Review makes; it only points the panel, it never opens it.
  // t1jb: never another Chat's run; a Chat with none active (finished, stopped, or on another computer) leaves the
  // panel empty. Only once this Chat's runs have loaded, so a slow load doesn't blank the panel early.
  const following = variant === "thread" ? [...list].reverse().find((run) => ACTIVE_BROWSER_RUN_STATES.includes(run.state))?.runId ?? null : null;
  const loaded = variant === "thread" && runs.data !== undefined;
  useEffect(() => { if (loaded) showRunInAgentPanel(following); }, [loaded, following, chatId]);
  if (list.length === 0) return null;
  return (
    <div className="bu-thread st-root ph-no-capture" data-testid="chat-browser-runs">
      {health.failing ? <SectionStaleBanner text="Showing the last update" onRetry={runs.reload} /> : null}
      {actions.error ? <p role="alert" className="bu-caption">{actions.error}</p> : null}
      {list.map((run) => {
        if (variant === "overlay") {
          return <OverlayBrowserRun key={run.runId} run={run} busy={actions.isBusy(run.runId)} canTakeControl={canTakeControl}
            onAction={actions.run} onDecide={actions.decide} omit={[...omit, "retry", "wake"]} voiceApprovalAvailable={false} />;
        }
        const status = retryState?.runId === run.runId ? retryState.status : undefined;
        const pending = status === "pending";
        const failed = status === "failed";
        const chatBusy = Boolean(retry?.target.busy);
        const canRetry = pending || Boolean(resolveBrowserRetryTurn(run, retry?.target));
        const feedback = failed ? "Couldn't retry this browser run. Check the Chat and try again."
          : chatBusy && !pending ? "Wait for the current Chat run to finish." : undefined;
        const rowRetry = canRetry || failed
          ? { disabled: chatBusy || retryState?.status === "pending", pending, feedback, failed }
          : undefined;
        return <ThreadRun key={run.runId} client={client} run={run} actions={actions} onAction={actions.run}
          onOpenSettings={onOpenSettings} omit={canRetry ? omit : [...omit, "retry", "wake"]} retry={rowRetry} canTakeControl={canTakeControl} />;
      })}
    </div>
  );
}
