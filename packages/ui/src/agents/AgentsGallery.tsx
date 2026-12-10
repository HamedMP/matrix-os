import { useEffect, useState } from "react";
import type { InboxTarget, ProjectCi, ProjectTestRun, ProjectTestsState, ReviewBatch } from "@matrix-os/contracts/agents-orchestration";
import { ReviewBatchPanel } from "./ReviewBatchPanel.js";
import type { AgentsClient } from "./agents-client.js";
import { TestsCiTab } from "./TestsCiTab.js";
import { StatusUsageSegment } from "../ai-usage/StatusUsageSegment.js";
import { createMissionFixtureClient } from "../mission-control/fixture-client.js";
import { MissionControlApp } from "../mission-control/MissionControlApp.js";
import "../mission-control/mission-control.css";
import { AgentsPage } from "./AgentsPage.js";
import { createAgentsFixtureStore } from "./agents-fixture.js";
import type { AgentsInboxStore } from "./inbox-store.js";
import { AgentToastCard } from "./AgentToastCard.js";
import { inboxRowKey, inboxRows } from "./inbox-model.js";
import { useAgentsInbox } from "./use-agents-inbox.js";

function describe(target: InboxTarget): string {
  if (target.kind === "terminal" || target.kind === "approval") return `terminal ${target.tabId}`;
  return target.kind;
}

/**
 * Gallery frame for Figma 3c.1 Running and 3c.3 Activity: the real Agents page over an in-memory
 * gateway with Figma's agents on three computers. Open, dismiss, snooze, mark read, stop and the
 * session menu all change the fixture, so every control can be tried without live agents.
 */
export function AgentsGallery() {
  const [store, setStore] = useState<AgentsInboxStore | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [missionClient] = useState(() => createMissionFixtureClient());
  useEffect(() => {
    const next = createAgentsFixtureStore();
    setStore(next);
    return () => next.stop();
  }, []);
  return <section id="agents-gallery" className="st-gallery-board" aria-label="Agents preview">
    <h3>Agents · Running and Activity</h3>
    <p>3039:4549 · 3039:5283 · fixture computers Main computer, This computer, build-server.{opened ? ` Last opened: ${opened}.` : ""}</p>
    {store ? <ToastsPreview store={store} onOpen={setOpened} /> : null}
    <div data-agents-gallery-frame style={{ height: 838, border: "1px solid var(--studio-border-default)", borderRadius: 10, overflow: "hidden" }}>
      {store ? <AgentsPage store={store} device="gallery" computerCount={3} board={{ count: null, content: <MissionControlApp client={missionClient} chrome="board" /> }}
        onOpen={(target, context) => setOpened(`${describe(target)} on ${context.computerId}`)} /> : null}
    </div>
  </section>;
}

/** Figma 3c.2 toasts from the same fixture: one that needs you, one finished, one failed. */
function ToastsPreview({ store, onOpen }: { store: AgentsInboxStore; onOpen(text: string): void }) {
  const computers = useAgentsInbox(store);
  const [dismissed, setDismissed] = useState<readonly string[]>([]);
  const rows = inboxRows(computers);
  const picks = ["ux-pass", "review-3753", "deploy-check"].flatMap((title) => rows.filter((row) => row.item.title === title).slice(0, 1))
    .filter((row) => !dismissed.includes(inboxRowKey(row)));
  return <div data-agents-toasts style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 16, minHeight: 60 }}>
    {picks.map((row) => <AgentToastCard key={inboxRowKey(row)} row={row} store={store} needsYou={2}
      onOpen={() => onOpen(`${row.item.title} from its toast`)} onOpenInbox={() => onOpen("the Activity inbox")}
      onDismiss={() => setDismissed((current) => [...current, inboxRowKey(row)])} />)}
  </div>;
}

const PROJECT = "/home/matrix/home/projects/matrix-os";

/** Figma 3h.3's run: one failing gateway test, then the rerun passes. */
function fixtureTestsClient(): AgentsClient {
  const iso = (ago: number) => new Date(Date.now() - ago).toISOString();
  const failingRun: ProjectTestRun = {
    id: "00000000-0000-4000-8000-0000000000a1", state: "done", failedOnly: false, command: ["pnpm", "test"], framework: "vitest",
    startedAt: iso(170_000), finishedAt: iso(9_000), exitCode: 1, passed: 7, failed: 2, moreFailures: 1,
    failures: [{ file: "tests/gateway/terminal/reconnect.test.ts", name: "reconnects after close (2 of 9)", message: "expected \"open\" received \"closing\"", line: 43 }],
    passedFiles: [{ file: "tests/gateway/terminal/attach.test.ts", tests: 18, durationMs: 800 }],
  };
  let state: ProjectTestsState = { command: ["pnpm", "test"], latest: failingRun };
  let ci: ProjectCi = { state: "ok", pr: { number: 3772, url: "https://github.com/HamedMP/matrix-os/pull/3772" }, checks: [
    { name: "typecheck", state: "passed", startedAt: iso(300_000), completedAt: iso(258_000), url: null },
    { name: "pattern scan", state: "passed", startedAt: iso(300_000), completedAt: iso(282_000), url: null },
    { name: "unit · gateway", state: "failed", startedAt: iso(300_000), completedAt: iso(139_000), url: null },
    { name: "shell production build", state: "running", startedAt: iso(120_000), completedAt: null, url: null },
    { name: "unit · shell", state: "passed", startedAt: iso(300_000), completedAt: iso(182_000), url: null },
  ] };
  return { projectTests: {
    state: () => Promise.resolve(state),
    ci: () => Promise.resolve(ci),
    // 3h.3 Rerun failed checks: the failed check goes back to running, as GitHub shows a rerun.
    rerunFailedCi: () => new Promise((resolve) => setTimeout(() => {
      if (ci.state === "ok") ci = { ...ci, checks: ci.checks.map((check) => check.state === "failed" ? { ...check, state: "running", startedAt: iso(0), completedAt: null } : check) };
      resolve({ state: "ok", runs: 1 });
    }, 1200)),
    run: (_path: string, failedOnly: boolean) => {
      const started: ProjectTestRun = { ...failingRun, id: "00000000-0000-4000-8000-0000000000a2", state: "running", failedOnly, startedAt: iso(0), finishedAt: null, exitCode: null, passed: null, failed: null, failures: [], moreFailures: 0, passedFiles: [] };
      state = { ...state, latest: started };
      setTimeout(() => { state = { ...state, latest: { ...started, state: "done", finishedAt: iso(0), exitCode: 0, passed: 9, failed: 0, passedFiles: [...failingRun.passedFiles, { file: "tests/gateway/terminal/reconnect.test.ts", tests: 9, durationMs: 1400 }] } }; }, 2500);
      return Promise.resolve(started);
    },
  } } as unknown as AgentsClient;
}

/** Gallery frame for Figma 3h.3 / 83.8: the Tests & CI right panel on a fixture project. Rerun failed runs and passes. */
export function TestsCiGallery() {
  const [client] = useState(fixtureTestsClient);
  const [opened, setOpened] = useState<string | null>(null);
  return <section id="tests-ci-gallery" className="st-gallery-board" aria-label="Tests and CI preview">
    <h3>Tests & CI · right panel</h3>
    <p>3095:49976 · 83.8 · fixture project matrix-os.{opened ? ` Opened ${opened}.` : ""}</p>
    <div data-tests-ci-frame style={{ width: 400, minHeight: 420, border: "1px solid var(--studio-border-default)", borderRadius: 10, overflow: "hidden", background: "var(--studio-surface-base)" }}>
      <TestsCiTab client={() => client} context={{ computerId: "primary", projectPath: PROJECT,
        openFile: (path, at) => setOpened(`${path.slice(PROJECT.length + 1)}${at ? `:${at.line}` : ""}`) }} />
    </div>
  </section>;
}

/** Spend fixture for 11.2 (one computer, today and 30 days). */
const usageFixture = async () => ({ empty: false, todayMicroUsd: 41_200_000, last30MicroUsd: 812_000_000,
  sparkline: [12, 18, 9, 22, 30, 26, 14, 41, 38, 29, 33, 41].map((usd) => usd * 1_000_000),
  byHarness: [{ harness: "claude" as const, todayMicroUsd: 28_100_000, todayTokens: 2_100_000 }, { harness: "codex" as const, todayMicroUsd: 12_900_000, todayTokens: 900_000 }],
  observedAt: new Date().toISOString() });

/** Figma 11.2: the status-bar spend segment with its popover, on a fixture summary. Click the segment to open it. */
export function UsageSegmentGallery() {
  return <section id="usage-gallery" className="st-gallery-board" aria-label="Usage segment preview">
    <h3>Status bar · AI usage</h3>
    <p>3077:27160 · click the segment.</p>
    <div data-usage-frame style={{ display: "flex", justifyContent: "flex-end", alignItems: "flex-end", height: 420, padding: 8, border: "1px solid var(--studio-border-default)", borderRadius: 10 }}>
      <StatusUsageSegment load={usageFixture} onOpenUsage={() => undefined} />
    </div>
  </section>;
}

/** Figma 3h.4's batch: three comments, one already addressed by fix-ci. Send batch delivers to the chosen agents. */
function fixtureReviewClient(): AgentsClient {
  const comment = (n: number, path: string, line: number, body: string, addressed: boolean) => ({
    id: `00000000-0000-4000-8000-0000000000c${n}`, kind: path.endsWith(".md") ? "markdown" as const : "diff" as const, path, line, endLine: null, body,
    addressedBy: addressed ? { nodeId: "fixture.fix-ci", name: "fix-ci · claude" } : null, addressedCommit: addressed ? "3e1f2a" : null, addressedAt: addressed ? new Date().toISOString() : null,
  });
  let batch: ReviewBatch = { id: "00000000-0000-4000-8000-0000000000b1", title: "PR #3761 review", state: "draft", revision: 1, recipients: [],
    comments: [
      comment(1, "packages/gateway/src/terminal/reconnect.ts", 41, "Use the AbortSignal for the listener too", true),
      comment(2, "packages/gateway/src/terminal/reconnect.ts", 43, "Name the 2000ms constant", false),
      comment(3, "docs/dev/releases.md", 12, "Mention the soak test in the checklist", false),
    ], counts: { total: 3, addressed: 1 } };
  return { reviewBatches: {
    get: () => Promise.resolve(batch),
    send: (_id: string, nodeIds: string[]) => {
      batch = { ...batch, state: "sent", revision: batch.revision + 1, recipients: nodeIds.map((nodeId) => ({ nodeId, name: nodeId === "fixture.fix-ci" ? "fix-ci" : "ux-pass", state: "delivered" as const })) };
      return Promise.resolve(batch);
    },
  } } as unknown as AgentsClient;
}

export function ReviewBatchGallery() {
  const [client] = useState(fixtureReviewClient);
  const [closed, setClosed] = useState(false);
  return <section id="review-batch-gallery" className="st-gallery-board" aria-label="Review batch preview">
    <h3>Review batch</h3>
    <p>3095:50701 · pick agents and Send batch.{closed ? " Closed." : ""}</p>
    <div data-review-frame style={{ width: 440, padding: 8 }}>
      <ReviewBatchPanel client={client} batchId="00000000-0000-4000-8000-0000000000b1" onClose={() => setClosed(true)}
        agents={[{ nodeId: "fixture.fix-ci", name: "fix-ci", harness: "claude" }, { nodeId: "fixture.ux-pass", name: "ux-pass", harness: "codex" }]} />
    </div>
  </section>;
}

/** Figma 90.1–90.6: Activity with the watchdog's deadlock, refused wait and stalled agent. Cancel a wait to break the cycle. */
export function WatchdogGallery() {
  const [store, setStore] = useState<AgentsInboxStore | null>(null);
  const [last, setLast] = useState<string | null>(null);
  // 85.11 actions without a live handler yet: the gallery names what each would do.
  const say = (action: string) => (row: { item: { title: string } }) => setLast(`${action} · ${row.item.title}`);
  useEffect(() => {
    const next = createAgentsFixtureStore(Date.now, "watchdog");
    setStore(next);
    return () => next.stop();
  }, []);
  return <section id="watchdog-gallery" className="st-gallery-board" aria-label="Agents watchdog preview">
    <h3>Agents · Activity · deadlock, stalled, sign-in, usage, maybe</h3>
    <p>3442:238135 · 3442:238533 · 3324:218308.{last ? ` Last action: ${last}.` : ""}</p>
    <div data-watchdog-frame style={{ height: 838, border: "1px solid var(--studio-border-default)", borderRadius: 10, overflow: "hidden" }}>
      {store ? <AgentsPage store={store} device="gallery" computerCount={3} onOpen={() => setLast("Open")}
        blockedActions={{ sign_in: say("Sign in"), switch_account: say("Switch account"), move: say("Move"), wait_for_reset: say("Wait for reset"), not_blocked: say("Not blocked") }} /> : null}
    </div>
  </section>;
}
