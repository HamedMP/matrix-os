import { useEffect, useState } from "react";
import { ExternalLink, FlaskConical, RotateCw } from "lucide-react";
import type { CiCheck, ProjectCi, ProjectTestFailure, ProjectTestRun, ProjectTestsState } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsClient } from "./agents-client.js";
import { checkDetail, ciRerunText, ciUnavailableText, durationText, failureTitle, filePath, localHeader } from "./tests-ci-model.js";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { Status } from "../studio/primitives/Status.js";
import type { StudioStatusKind } from "../studio/icon-map.js";
import "./agents-page.css";

const POLL_MS = 2_000;
const CI_POLL_MS = 30_000;

export interface TestsCiContext {
  computerId: string;
  projectPath: string | null;
  openFile(path: string, at?: { line: number; column?: number }): void;
}

const CHECK_STATUS: Record<CiCheck["state"], StudioStatusKind> = {
  passed: "done", failed: "failed", running: "working", pending: "idle", skipped: "none", cancelled: "none",
};

const selectProject = "Open a project on a connected Matrix computer to see its tests.";
const unavailableCopy = {
  disconnected: { title: "This computer is not connected", text: "Tests come back when it reconnects." },
  mismatch: { title: "The active tab is on another computer", text: "Open Tests & CI from the tab containing the project." },
  ssh: { title: "Tests & CI is unavailable on SSH computers", text: selectProject },
  local: { title: "Tests & CI is unavailable on this local computer", text: selectProject },
  unsupported: { title: "Tests & CI is unavailable on this computer", text: selectProject },
};

function Empty({ title, text }: { title: string; text: string }) {
  return <div className="agents-ci-empty">
    <FlaskConical size={20} aria-hidden />
    <p className="agents-ci-empty-title">{title}</p>
    <p>{text}</p>
  </div>;
}

function useProjectTests(api: AgentsClient | null, projectPath: string | null, key: string) {
  const [state, setState] = useState<{ key: string; value: ProjectTestsState } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const current = state?.key === key ? state.value : null;
  const running = current?.latest?.state === "running";

  useEffect(() => {
    if (!api || !projectPath) return;
    let live = true;
    api.projectTests.state(projectPath).then((value) => {
      if (!live) return;
      setState({ key, value });
      setError(null);
    }, (failure: unknown) => {
      console.warn("[agents] project tests unavailable:", failure instanceof Error ? failure.name : "unknown_error");
      if (live) setError("Tests are unavailable right now");
    });
    return () => { live = false; };
  }, [api, projectPath, key, tick]);

  // Poll only while a run is going.
  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => setTick((n) => n + 1), POLL_MS);
    return () => clearTimeout(timer);
  }, [running, tick]);

  async function run(failedOnly: boolean) {
    if (!api || !projectPath) return;
    try {
      const started = await api.projectTests.run(projectPath, failedOnly);
      setState((previous) => (previous && previous.key === key ? { key, value: { ...previous.value, latest: started } } : previous));
      setTick((n) => n + 1);
    } catch (failure: unknown) {
      console.warn("[agents] project tests run failed:", failure instanceof Error ? failure.name : "unknown_error");
      setError("Could not start the tests · Try again");
    }
  }
  return { current, error, running, run };
}

function useProjectCi(api: AgentsClient | null, projectPath: string | null, key: string) {
  const [ci, setCi] = useState<{ key: string; value: ProjectCi | "error" } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!api || !projectPath) return;
    let live = true;
    api.projectTests.ci(projectPath).then((value) => { if (live) setCi({ key, value }); }, (failure: unknown) => {
      console.warn("[agents] project CI unavailable:", failure instanceof Error ? failure.name : "unknown_error");
      if (live) setCi({ key, value: "error" });
    });
    return () => { live = false; };
  }, [api, projectPath, key, tick]);
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), CI_POLL_MS);
    return () => clearInterval(timer);
  }, []);
  return { value: ci?.key === key ? ci.value : null, refresh: () => setTick((n) => n + 1) };
}

/** 3h.3 "Rerun failed checks": one request at a time; the answer stays until the project changes. */
function useCiRerun(api: AgentsClient | null, projectPath: string | null, key: string, onDone: () => void) {
  const [state, setState] = useState<{ key: string; pending: boolean; text: string | null; failed: boolean } | null>(null);
  const current = state?.key === key ? state : null;
  async function rerun() {
    if (!api || !projectPath || current?.pending) return;
    setState({ key, pending: true, text: null, failed: false });
    try {
      const result = await api.projectTests.rerunFailedCi(projectPath);
      setState({ key, pending: false, text: ciRerunText(result), failed: result.state !== "ok" });
      if (result.state === "ok") onDone();
    } catch (failure: unknown) {
      console.warn("[agents] CI rerun failed:", failure instanceof Error ? failure.name : "unknown_error");
      setState({ key, pending: false, text: "Couldn't rerun the checks. Try again.", failed: true });
    }
  }
  return { pending: current?.pending ?? false, text: current?.text ?? null, failed: current?.failed ?? false, rerun };
}

/** One failure in the mono block (Figma 3h.3): FAIL file, › test, message, then "at file:line" opens it. */
function FailureBlock({ failure, projectPath, openFile }: { failure: ProjectTestFailure; projectPath: string; openFile: TestsCiContext["openFile"] }) {
  const title = failureTitle(failure);
  const test = title.split(" › ").slice(1).join(" › ") || title;
  function open() {
    if (!failure.file) return;
    const path = filePath(projectPath, failure.file);
    if (failure.line) openFile(path, { line: failure.line });
    else openFile(path);
  }
  return <li className="agents-ci-failure">
    {failure.file ? <p><span className="agents-ci-fail">FAIL</span> {failure.file}</p> : null}
    <p className="agents-ci-dim">› {test}</p>
    {failure.message ? <p className="agents-ci-fail">{failure.message}</p> : null}
    {failure.file ? <button type="button" aria-label={`Open ${title}`} className="agents-ci-at" onClick={open}>
      at {failure.file.split("/").pop()}{failure.line ? `:${failure.line}` : ""}</button> : null}
  </li>;
}

function RunResults({ run, projectPath, openFile }: { run: ProjectTestRun; projectPath: string; openFile: TestsCiContext["openFile"] }) {
  return <>
    {run.failures.length > 0 || run.moreFailures > 0 ? <ul className="agents-ci-failures">
      {run.failures.map((failure) => <FailureBlock key={`${failure.file ?? ""}:${failure.name}`} failure={failure} projectPath={projectPath} openFile={openFile} />)}
      {run.moreFailures > 0 ? <li className="agents-ci-dim">and {run.moreFailures} more failures</li> : null}
    </ul> : null}
    {run.passedFiles.length > 0 ? <ul className="agents-ci-rows">
      {run.passedFiles.map((file) => <li key={file.file} className="agents-ci-row">
        <Status status="done" />
        <span className="agents-ci-name">{file.file.split("/").pop()}</span>
        <span className="agents-ci-detail">{file.tests} tests{file.durationMs !== null ? ` · ${durationText(file.durationMs)}` : ""}</span>
      </li>)}
    </ul> : null}
  </>;
}

function LocalTests({ tests, projectPath, openFile }: { tests: ReturnType<typeof useProjectTests>; projectPath: string; openFile: TestsCiContext["openFile"] }) {
  const latest = tests.current?.latest ?? null;
  const finished = latest && latest.state !== "running" ? latest : null;
  const header = localHeader(tests.current, tests.running);
  const clean = latest?.state === "done" && (latest.failed === null ? latest.exitCode === 0 : latest.failed === 0);
  const status: StudioStatusKind = tests.running ? "working" : !latest ? "idle" : clean ? "done" : "failed";
  return <section aria-label="Local tests" className="agents-ci-section">
    {tests.error ? <p role="alert" className="agents-ci-alert">{tests.error}</p> : null}
    {tests.current?.command === null
      ? <Empty title="No test command found" text="Add a test script to package.json, or a pyproject.toml for pytest." />
      : <div className="agents-ci-row agents-ci-row-head"><Status status={status} /><span className="agents-ci-name">{header.label}</span></div>}
    {finished ? <RunResults run={finished} projectPath={projectPath} openFile={openFile} /> : null}
    {header.action ? <div className="agents-ci-actions">
      <Button tone="studio" variant="outline" size="sm" disabled={tests.running} onClick={() => { void tests.run(header.failedOnly); }}>
        <RotateCw aria-hidden size={13} />{header.action}</Button>
    </div> : null}
  </section>;
}

function CheckRow({ check, now }: { check: CiCheck; now: number }) {
  return <li className="agents-ci-row">
    <Status status={CHECK_STATUS[check.state]} />
    {check.url ? <a href={check.url} target="_blank" rel="noopener noreferrer" className="agents-ci-name">{check.name}</a> : <span className="agents-ci-name">{check.name}</span>}
    <span className="agents-ci-detail" data-tone={check.state === "failed" ? "failed" : undefined}>{checkDetail(check, now)}</span>
  </li>;
}

function CiSection({ ci, rerun }: { ci: ProjectCi | "error" | null; rerun: ReturnType<typeof useCiRerun> }) {
  if (ci === null) return <p className="agents-ci-note">Checks · reading…</p>;
  if (ci === "error") return <p className="agents-ci-note">CI is unavailable right now</p>;
  if (ci.state === "unavailable") return <p className="agents-ci-note">{ciUnavailableText(ci)}</p>;
  const now = Date.now();
  const failing = ci.checks.filter((check) => check.state === "failed").length;
  return <>
    <header className="agents-ci-head">
      <h3>Checks · PR #{ci.pr.number}</h3>
      {failing > 0 ? <Pill tone="failed">{failing} failing</Pill> : null}
      <a href={ci.pr.url} target="_blank" rel="noopener noreferrer" className="agents-ci-link" aria-label="Open on GitHub" title="Open on GitHub"><ExternalLink size={13} aria-hidden /></a>
    </header>
    {ci.checks.length === 0 ? <p className="agents-ci-note">No checks reported for this pull request</p>
      : <ul className="agents-ci-rows">{ci.checks.map((check) => <CheckRow key={`${check.name}|${check.url ?? ""}|${check.startedAt ?? ""}`} check={check} now={now} />)}</ul>}
    {rerun.text ? <p role={rerun.failed ? "alert" : "status"} className={rerun.failed ? "agents-ci-alert" : "agents-ci-note"}>{rerun.text}</p> : null}
    {failing > 0 || rerun.pending ? <div className="agents-ci-actions">
      <Button tone="studio" variant="outline" size="sm" disabled={rerun.pending} aria-busy={rerun.pending || undefined} onClick={() => { void rerun.rerun(); }}>
        <RotateCw aria-hidden size={13} />{rerun.pending ? "Rerunning checks…" : "Rerun failed checks"}</Button>
    </div> : null}
  </>;
}

/**
 * Tests & CI right-panel tab (Figma 83.8): the active project's local test run with
 * each failure (Open at its line, Re-run failed) and its pull request's CI checks.
 * It reads `context` fresh on every render (D22) and polls only while a run is going.
 */
export function TestsCiTab({ context, client, unavailableReason = "disconnected" }: {
  context: TestsCiContext;
  client: () => AgentsClient | null;
  unavailableReason?: keyof typeof unavailableCopy;
}) {
  const api = client();
  const projectPath = context.projectPath;
  const key = `${context.computerId}|${projectPath ?? ""}`;
  const tests = useProjectTests(api, projectPath, key);
  const ci = useProjectCi(api, projectPath, key);
  const rerun = useCiRerun(api, projectPath, key, ci.refresh);
  if (!projectPath) return <Empty title="Open a project to see its tests" text="Tests & CI follows the active tab's project." />;
  if (!api) return <Empty {...unavailableCopy[unavailableReason]} />;
  return <div className="agents-ci" data-testid="tests-ci-tab">
    <section aria-label="CI" className="agents-ci-section"><CiSection ci={ci.value} rerun={rerun} /></section>
    <LocalTests tests={tests} projectPath={projectPath} openFile={context.openFile} />
  </div>;
}
