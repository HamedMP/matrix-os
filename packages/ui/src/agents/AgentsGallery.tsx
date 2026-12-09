import { useEffect, useState } from "react";
import type { InboxTarget, ProjectCi, ProjectTestRun, ProjectTestsState } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsClient } from "./agents-client.js";
import { TestsCiTab } from "./TestsCiTab.js";
import { StatusUsageSegment } from "../ai-usage/StatusUsageSegment.js";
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
  useEffect(() => {
    const next = createAgentsFixtureStore();
    setStore(next);
    return () => next.stop();
  }, []);
  return <section id="agents-gallery" className="st-gallery-board" aria-label="Agents preview">
    <h3>Agents · Running and Activity</h3>
    <p>3039:4549 · 3039:5283 · fixture computers Main computer, This Mac, build-server.{opened ? ` Last opened: ${opened}.` : ""}</p>
    {store ? <ToastsPreview store={store} onOpen={setOpened} /> : null}
    <div data-agents-gallery-frame style={{ height: 838, border: "1px solid var(--studio-border-default)", borderRadius: 10, overflow: "hidden" }}>
      {store ? <AgentsPage store={store} device="gallery" computerCount={3}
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
  const ci: ProjectCi = { state: "ok", pr: { number: 3772, url: "https://github.com/HamedMP/matrix-os/pull/3772" }, checks: [
    { name: "typecheck", state: "passed", startedAt: iso(300_000), completedAt: iso(258_000), url: null },
    { name: "pattern scan", state: "passed", startedAt: iso(300_000), completedAt: iso(282_000), url: null },
    { name: "unit · gateway", state: "failed", startedAt: iso(300_000), completedAt: iso(139_000), url: null },
    { name: "shell production build", state: "running", startedAt: iso(120_000), completedAt: null, url: null },
    { name: "unit · shell", state: "passed", startedAt: iso(300_000), completedAt: iso(182_000), url: null },
  ] };
  return { projectTests: {
    state: () => Promise.resolve(state),
    ci: () => Promise.resolve(ci),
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
