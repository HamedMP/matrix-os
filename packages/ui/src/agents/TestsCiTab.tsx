import { useEffect, useState, type CSSProperties } from "react";
import { Check, CircleDashed, CircleX, ExternalLink, FlaskConical, LoaderCircle, MinusCircle } from "lucide-react";
import type { CiCheck, ProjectCi, ProjectTestsState } from "@matrix-os/contracts/agents-orchestration";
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

/**
 * Tests & CI right-panel tab (Figma 83.8): the active project's local test run with
 * each failure (Open at its line, Re-run failed) and its pull request's CI checks.
 * It reads `context` fresh on every render (D22) and polls only while a run is going.
 */
export function TestsCiTab({ context, client }: { context: TestsCiContext; client: () => AgentsClient | null }) {
  const api = client();
  const projectPath = context.projectPath;
  const [state, setState] = useState<{ key: string; value: ProjectTestsState } | null>(null);
  const [ci, setCi] = useState<{ key: string; value: ProjectCi | "error" } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [ciTick, setCiTick] = useState(0);
  const key = `${context.computerId}|${projectPath ?? ""}`;
  const current = state?.key === key ? state.value : null;
  const currentCi = ci?.key === key ? ci.value : null;
  const running = current?.latest?.state === "running";

  useEffect(() => {
    if (!api || !projectPath) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    api.projectTests.state(projectPath).then((value) => {
      if (!live) return;
      setState({ key, value });
      setError(null);
      if (value.latest?.state === "running") timer = setTimeout(() => setTick((n) => n + 1), POLL_MS);
    }, (failure: unknown) => {
      console.warn("[agents] project tests unavailable:", failure instanceof Error ? failure.name : "unknown_error");
      if (live) setError("Tests are unavailable right now");
    });
    return () => { live = false; clearTimeout(timer); };
  }, [api, projectPath, key, tick]);

  useEffect(() => {
    if (!api || !projectPath) return;
    let live = true;
    api.projectTests.ci(projectPath).then((value) => { if (live) setCi({ key, value }); }, (failure: unknown) => {
      console.warn("[agents] project CI unavailable:", failure instanceof Error ? failure.name : "unknown_error");
      if (live) setCi({ key, value: "error" });
    });
    const timer = setInterval(() => setCiTick((n) => n + 1), CI_POLL_MS);
    return () => { live = false; clearInterval(timer); };
  }, [api, projectPath, key, ciTick]);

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

  if (!projectPath) return <Empty title="Open a project to see its tests" text="Tests & CI follows the active tab's project." />;
  if (!api) return <Empty title="This computer is not connected" text="Tests come back when it reconnects." />;
  const latest = current?.latest ?? null;
  const rerunnable = latest?.state === "done" && latest.failures.some((failure) => failure.file);
  const now = Date.now();

  return <div className="flex flex-col text-xs" data-testid="tests-ci-tab">
    <section aria-label="Local tests" className="border-b" style={border}>
      {error ? <p role="alert" className="px-3 py-2" style={{ color: red }}>{error}</p> : null}
      {current && current.command === null
        ? <Empty title="No test command found" text="Add a test script to package.json, or a pyproject.toml for pytest." />
        : <div className="flex items-center gap-2 px-3 py-2.5">
          <p className="flex-1 font-medium">{latest ? `Local · ${runSummary(latest)}` : current ? "Local · not run yet" : "Local · reading…"}</p>
          {current?.command ? <button type="button" disabled={running} className="rounded-md border px-2 py-0.5 disabled:opacity-50" style={border}
            onClick={() => { void run(Boolean(rerunnable)); }}>{running ? "Running…" : rerunnable ? "Re-run failed" : "Run tests"}</button> : null}
        </div>}
      {latest && latest.state !== "running" ? <ul className="flex flex-col border-t" style={border}>
        {latest.failures.map((failure) => <li key={`${failure.file ?? ""}:${failure.name}`} className="flex items-start gap-2 px-3 py-1.5">
          <CircleX size={14} color={red} className="mt-0.5 shrink-0" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{failureTitle(failure)}</p>
            {failure.message ? <p className="truncate" style={muted}>{failure.message}</p> : null}
          </div>
          {failure.file ? <button type="button" aria-label={`Open ${failureTitle(failure)}`} className="shrink-0 px-1 font-medium"
            onClick={() => {
              const path = filePath(projectPath, failure.file!);
              if (failure.line) context.openFile(path, { line: failure.line });
              else context.openFile(path);
            }}>Open</button> : null}
        </li>)}
        {latest.moreFailures > 0 ? <li className="px-3 py-1.5" style={muted}>and {latest.moreFailures} more failures</li> : null}
        {latest.passedFiles.map((file) => <li key={file.file} className="flex items-start gap-2 px-3 py-1.5">
          <Check size={14} color={green} className="mt-0.5 shrink-0" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{file.file.split("/").pop()}</p>
            <p style={muted}>{file.tests} tests{file.durationMs !== null ? ` · ${durationText(file.durationMs)}` : ""}</p>
          </div>
        </li>)}
      </ul> : null}
    </section>
    <section aria-label="CI">
      {currentCi === null ? <p className="px-3 py-2.5" style={muted}>CI · reading…</p>
        : currentCi === "error" ? <p className="px-3 py-2.5" style={muted}>CI is unavailable right now</p>
          : currentCi.state === "unavailable" ? <p className="px-3 py-2.5" style={muted}>{ciUnavailableText(currentCi)}</p>
            : <>
              <div className="flex items-center gap-2 border-b px-3 py-2.5" style={border}>
                <p className="flex-1 font-medium">CI · PR #{currentCi.pr.number}</p>
                <a href={currentCi.pr.url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 font-medium"><ExternalLink size={12} aria-hidden />Open on GitHub</a>
              </div>
              {currentCi.checks.length === 0 ? <p className="px-3 py-2" style={muted}>No checks reported for this pull request</p>
                : <ul className="flex flex-col py-1">
                  {currentCi.checks.map((check) => <li key={`${check.name}|${check.url ?? ""}|${check.startedAt ?? ""}`} className="flex items-center gap-2 px-3 py-1.5">
                    <CheckIcon state={check.state} />
                    {check.url ? <a href={check.url} target="_blank" rel="noopener noreferrer" className="flex-1 truncate">{check.name}</a> : <span className="flex-1 truncate">{check.name}</span>}
                    <span style={check.state === "failed" ? { color: red } : muted}>{checkDetail(check, now)}</span>
                  </li>)}
                </ul>}
            </>}
    </section>
  </div>;
}
