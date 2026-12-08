import { useEffect, useState, type CSSProperties } from "react";
import { Check, CircleDashed, CircleX, ExternalLink, FlaskConical, LoaderCircle, MinusCircle } from "lucide-react";
import type { CiCheck, ProjectCi, ProjectTestFailure, ProjectTestRun, ProjectTestsState } from "@matrix-os/contracts/agents-orchestration";
import type { AgentsClient } from "./agents-client.js";
import { checkDetail, ciUnavailableText, durationText, failureTitle, filePath, runSummary } from "./tests-ci-model.js";

const muted: CSSProperties = { color: "var(--text-tertiary, var(--muted-foreground))" };
const border: CSSProperties = { borderColor: "var(--border-subtle, var(--border))" };
const red = "#DC2626";
const green = "#16A34A";
const amber = "#D97706";
const POLL_MS = 2_000;
const CI_POLL_MS = 30_000;

export interface TestsCiContext {
  computerId: string;
  projectPath: string | null;
  openFile(path: string, at?: { line: number; column?: number }): void;
}

function CheckIcon({ state }: { state: CiCheck["state"] }) {
  if (state === "passed") return <Check size={14} color={green} aria-hidden />;
  if (state === "failed") return <CircleX size={14} color={red} aria-hidden />;
  if (state === "running") return <LoaderCircle size={14} color={amber} aria-hidden />;
  if (state === "pending") return <CircleDashed size={14} style={muted} aria-hidden />;
  return <MinusCircle size={14} style={muted} aria-hidden />;
}

function Empty({ title, text }: { title: string; text: string }) {
  return <div className="flex flex-col items-center gap-1 px-6 py-10 text-center text-xs">
    <FlaskConical size={20} style={muted} aria-hidden />
    <p className="font-medium">{title}</p>
    <p style={muted}>{text}</p>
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
  return ci?.key === key ? ci.value : null;
}

function FailureRow({ failure, projectPath, openFile }: { failure: ProjectTestFailure; projectPath: string; openFile: TestsCiContext["openFile"] }) {
  const title = failureTitle(failure);
  function open() {
    if (!failure.file) return;
    const path = filePath(projectPath, failure.file);
    if (failure.line) openFile(path, { line: failure.line });
    else openFile(path);
  }
  return <li className="flex items-start gap-2 px-3 py-1.5">
    <CircleX size={14} color={red} className="mt-0.5 shrink-0" aria-hidden />
    <div className="min-w-0 flex-1">
      <p className="truncate font-medium">{title}</p>
      {failure.message ? <p className="truncate" style={muted}>{failure.message}</p> : null}
    </div>
    {failure.file ? <button type="button" aria-label={`Open ${title}`} className="shrink-0 px-1 font-medium" onClick={open}>Open</button> : null}
  </li>;
}

function RunResults({ run, projectPath, openFile }: { run: ProjectTestRun; projectPath: string; openFile: TestsCiContext["openFile"] }) {
  return <ul className="flex flex-col border-t" style={border}>
    {run.failures.map((failure) => <FailureRow key={`${failure.file ?? ""}:${failure.name}`} failure={failure} projectPath={projectPath} openFile={openFile} />)}
    {run.moreFailures > 0 ? <li className="px-3 py-1.5" style={muted}>and {run.moreFailures} more failures</li> : null}
    {run.passedFiles.map((file) => <li key={file.file} className="flex items-start gap-2 px-3 py-1.5">
      <Check size={14} color={green} className="mt-0.5 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{file.file.split("/").pop()}</p>
        <p style={muted}>{file.tests} tests{file.durationMs !== null ? ` · ${durationText(file.durationMs)}` : ""}</p>
      </div>
    </li>)}
  </ul>;
}

function LocalTests({ tests, projectPath, openFile }: { tests: ReturnType<typeof useProjectTests>; projectPath: string; openFile: TestsCiContext["openFile"] }) {
  const { current, error, running } = tests;
  const latest = current?.latest ?? null;
  const rerunnable = latest?.state === "done" && latest.failures.some((failure) => failure.file);
  const label = latest ? `Local · ${runSummary(latest)}` : current ? "Local · not run yet" : "Local · reading…";
  return <section aria-label="Local tests" className="border-b" style={border}>
    {error ? <p role="alert" className="px-3 py-2" style={{ color: red }}>{error}</p> : null}
    {current?.command === null
      ? <Empty title="No test command found" text="Add a test script to package.json, or a pyproject.toml for pytest." />
      : <div className="flex items-center gap-2 px-3 py-2.5">
        <p className="flex-1 font-medium">{label}</p>
        {current?.command ? <button type="button" disabled={running} className="rounded-md border px-2 py-0.5 disabled:opacity-50" style={border}
          onClick={() => { void tests.run(Boolean(rerunnable)); }}>{running ? "Running…" : rerunnable ? "Re-run failed" : "Run tests"}</button> : null}
      </div>}
    {latest && latest.state !== "running" ? <RunResults run={latest} projectPath={projectPath} openFile={openFile} /> : null}
  </section>;
}

function CheckRow({ check, now }: { check: CiCheck; now: number }) {
  return <li className="flex items-center gap-2 px-3 py-1.5">
    <CheckIcon state={check.state} />
    {check.url ? <a href={check.url} target="_blank" rel="noopener noreferrer" className="flex-1 truncate">{check.name}</a> : <span className="flex-1 truncate">{check.name}</span>}
    <span style={check.state === "failed" ? { color: red } : muted}>{checkDetail(check, now)}</span>
  </li>;
}

function CiSection({ ci }: { ci: ProjectCi | "error" | null }) {
  if (ci === null) return <p className="px-3 py-2.5" style={muted}>CI · reading…</p>;
  if (ci === "error") return <p className="px-3 py-2.5" style={muted}>CI is unavailable right now</p>;
  if (ci.state === "unavailable") return <p className="px-3 py-2.5" style={muted}>{ciUnavailableText(ci)}</p>;
  const now = Date.now();
  return <>
    <div className="flex items-center gap-2 border-b px-3 py-2.5" style={border}>
      <p className="flex-1 font-medium">CI · PR #{ci.pr.number}</p>
      <a href={ci.pr.url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 font-medium"><ExternalLink size={12} aria-hidden />Open on GitHub</a>
    </div>
    {ci.checks.length === 0 ? <p className="px-3 py-2" style={muted}>No checks reported for this pull request</p>
      : <ul className="flex flex-col py-1">{ci.checks.map((check) => <CheckRow key={`${check.name}|${check.url ?? ""}|${check.startedAt ?? ""}`} check={check} now={now} />)}</ul>}
  </>;
}

/**
 * Tests & CI right-panel tab (Figma 83.8): the active project's local test run with
 * each failure (Open at its line, Re-run failed) and its pull request's CI checks.
 * It reads `context` fresh on every render (D22) and polls only while a run is going.
 */
export function TestsCiTab({ context, client }: { context: TestsCiContext; client: () => AgentsClient | null }) {
  const api = client();
  const projectPath = context.projectPath;
  const key = `${context.computerId}|${projectPath ?? ""}`;
  const tests = useProjectTests(api, projectPath, key);
  const ci = useProjectCi(api, projectPath, key);
  if (!projectPath) return <Empty title="Open a project to see its tests" text="Tests & CI follows the active tab's project." />;
  if (!api) return <Empty title="This computer is not connected" text="Tests come back when it reconnects." />;
  return <div className="flex flex-col text-xs" data-testid="tests-ci-tab">
    <LocalTests tests={tests} projectPath={projectPath} openFile={context.openFile} />
    <section aria-label="CI"><CiSection ci={ci} /></section>
  </div>;
}
