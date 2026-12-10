import { AgentMark, Button, cx, EmptyState, Icon, IconButton, InfoTip, Menu, MenuItem, Pill, Spinner } from "@matrix-os/studio-ui";
import { ArrowRight, Check, Circle, CircleX, ExternalLink, FolderGit2, Github, RotateCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useClient } from "@/platform/client";
import { fixtureActive } from "@/platform/launch";
import { notify } from "@/platform/notifications";
import { useWorkspace } from "@/platform/workspace";
import { GatewayError } from "@/features/source-control/api";
import { fileName, folderOf, pullRequestHref } from "@/features/source-control/model";
import { useRecipients } from "@/features/source-control/recipients";
import { useActiveRepo } from "@/features/source-control/repos";
import { sendComments } from "@/features/source-control/review";
import type { RepoRef } from "@/features/source-control/types";
import { projectCwd } from "@/features/studio/projects";
import { figmaCi, FIGMA_TESTS } from "./fixtures";
import { checksSummary } from "./model";
import { checkMeta, duration, projectCi, repoRelative, rerunFailedCi, runSummary, runTests, testsState, type CiCheck, type ProjectCi, type ProjectTestRun, type ProjectTestsState, type RerunFailed } from "./tests-api";

/**
 * Right panel · Tests & CI (83.8 `3246:205068`; 3h.3 `3095:49976`): the active project's latest local test
 * run with Re-run failed, and the CI checks of its branch's pull request with Open on GitHub. Failures can go
 * to a running agent as one review batch. `?fixture=figma` draws the Figma state (FIXTURE, dev only).
 */
const RUN_POLL_MS = 3_000;
const IDLE_POLL_MS = 30_000;

export function TestsPanel() {
  const { repo, loading } = useActiveRepo();
  if (!repo) {
    if (loading) return <div className="p-3" aria-busy />;
    return <div className="p-2"><EmptyState icon={FolderGit2} title="No projects yet" description="Add a project to run its tests here." className="w-full" /></div>;
  }
  return <RepoTests key={`${repo.computer}:${repo.slug}`} repo={repo} />;
}

function RepoTests({ repo }: { repo: RepoRef }) {
  const client = useClient();
  const figma = fixtureActive("figma");
  const [tests, setTests] = useState<ProjectTestsState | null>(figma ? FIGMA_TESTS : null);
  const [testsError, setTestsError] = useState<string | null>(null);
  const [ci, setCi] = useState<ProjectCi | null>(figma ? figmaCi() : null);
  const [starting, setStarting] = useState(false);
  const running = tests?.latest?.state === "running" || starting;

  const read = useCallback(async () => {
    if (figma) return;
    if (!repo.path) { setTestsError("This computer didn’t say where the project lives."); return; }
    try {
      setTests(await testsState(client, repo));
      setTestsError(null);
    } catch (error: unknown) {
      console.warn("[verify] tests state failed", error instanceof GatewayError ? error.kind : "unknown");
      setTestsError(error instanceof GatewayError && error.kind === "missing" ? "This computer needs an update for tests." : "This computer didn’t answer.");
    }
  }, [client, figma, repo]);

  const readCi = useCallback(async () => {
    if (figma || !repo.path) return;
    try {
      setCi(await projectCi(client, repo));
    } catch (error: unknown) {
      console.warn("[verify] ci failed", error instanceof GatewayError ? error.kind : "unknown");
      setCi({ state: "unavailable", reason: "error" });
    }
  }, [client, figma, repo]);

  useEffect(() => {
    void read();
    void readCi();
    const timer = setInterval(() => { void readCi(); }, IDLE_POLL_MS);
    return () => clearInterval(timer);
  }, [read, readCi]);

  useEffect(() => {
    if (!running || figma) return;
    const timer = setInterval(() => void read(), RUN_POLL_MS);
    return () => clearInterval(timer);
  }, [figma, read, running]);

  const run = async (failedOnly: boolean) => {
    if (figma) { notify({ tone: "info", title: "FIXTURE · nothing ran" }); return; }
    setStarting(true);
    try {
      const started = await runTests(client, repo, failedOnly);
      setTests((was) => ({ command: was?.command ?? started.command, latest: started }));
    } catch (error: unknown) {
      console.warn("[verify] run tests failed", error instanceof GatewayError ? error.kind : "unknown");
      notify({ tone: "error", title: error instanceof GatewayError && error.kind === "busy" ? "Tests are already running" : "Couldn’t start the tests" });
    } finally {
      setStarting(false);
      void read();
    }
  };

  return (
    <div className="flex flex-col">
      <LocalSection repo={repo} tests={tests} error={testsError} running={running} onRun={run} />
      <CiSection repo={repo} ci={ci} onRefresh={() => void readCi()} />
    </div>
  );
}

function SectionHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border-default pr-2 pl-3">
      <span className="type-body-medium min-w-0 flex-1 truncate text-text-primary">{title}</span>
      {children}
    </div>
  );
}

function LocalSection({ repo, tests, error, running, onRun }: { repo: RepoRef; tests: ProjectTestsState | null; error: string | null; running: boolean; onRun(failedOnly: boolean): void }) {
  if (error) return <><SectionHeader title="Local" /><p className="type-small px-3 py-2.5 text-text-muted">{error}</p></>;
  if (!tests) return <><SectionHeader title="Local" /><div className="h-12" aria-busy /></>;
  if (!tests.command) {
    return (
      <>
        <SectionHeader title="Local">
          <InfoTip label="How tests are found">Studio runs the project’s vitest, jest, bun or pytest. None was found in {repo.name}.</InfoTip>
        </SectionHeader>
        <p className="type-small px-3 py-2.5 text-text-muted">No test command found in {repo.name}.</p>
      </>
    );
  }
  const latest = tests.latest;
  const failed = latest?.failures.length ?? 0;
  return (
    <>
      <SectionHeader title={latest ? `Local · ${runSummary(latest)}` : "Local · not run yet"}>
        {running ? <Spinner size={12} /> : null}
        <Button size="sm" variant="outline" disabled={running} onClick={() => onRun(failed > 0)}>{failed > 0 ? "Re-run failed" : latest ? "Run again" : "Run tests"}</Button>
      </SectionHeader>
      {latest ? <RunRows repo={repo} run={latest} /> : <p className="type-small px-3 py-2.5 text-text-muted">Runs <span className="type-mono">{tests.command.join(" ")}</span> on this computer.</p>}
    </>
  );
}

function RunRows({ repo, run }: { repo: RepoRef; run: ProjectTestRun }) {
  const openFailure = (file: string | null) => {
    const relative = repoRelative(file, repo.path);
    if (!relative) return;
    const folder = folderOf(relative);
    const base = projectCwd(repo.path || undefined, repo.slug);
    useWorkspace.getState().openTab({ kind: "files", title: "Files", computer: repo.computer, params: { location: `folder:${folder ? `${base}/${folder}` : base}` } });
  };
  return (
    <div className="flex flex-col border-b border-border-default py-1">
      {run.failures.map((failure, index) => (
        <div key={`${failure.name}-${index}`} className="flex items-start gap-2.5 px-3 py-1.5">
          <Icon icon={CircleX} size={14} className="mt-0.5 shrink-0 text-status-failed" />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="type-body-medium truncate text-text-primary" title={failure.file ?? failure.name}>{failure.name}</span>
            {failure.message ? <span className="type-caption truncate text-text-muted">{failure.message}</span> : null}
          </div>
          {repoRelative(failure.file, repo.path) ? <Button size="sm" variant="ghost" onClick={() => openFailure(failure.file)}>Open</Button> : null}
        </div>
      ))}
      {run.moreFailures ? <span className="type-caption px-3 py-1 text-text-faint">and {run.moreFailures} more</span> : null}
      {run.passedFiles.slice(0, 20).map((file) => (
        <div key={file.file} className="flex items-start gap-2.5 px-3 py-1.5">
          <Icon icon={Check} size={14} className="mt-0.5 shrink-0 text-status-done" />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="type-body-medium truncate text-text-primary" title={file.file}>{fileName(file.file)}</span>
            <span className="type-caption text-text-muted">{file.tests} {file.tests === 1 ? "test" : "tests"}{file.durationMs !== null ? ` · ${duration(file.durationMs)}` : ""}</span>
          </div>
        </div>
      ))}
      {run.failures.length ? <SendFailures repo={repo} run={run} /> : null}
    </div>
  );
}

/** "Send failures to <agent>" (3h.3): the failures go to a running agent as one review batch. */
function SendFailures({ repo, run }: { repo: RepoRef; run: ProjectTestRun }) {
  const client = useClient();
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const recipients = useRecipients(repo, true);
  const comments = run.failures.flatMap((failure) => {
    const path = repoRelative(failure.file, repo.path);
    return path ? [{ path, line: failure.line, body: `Test failing: ${failure.name}${failure.message ? `\n${failure.message}` : ""}` }] : [];
  });
  if (!comments.length || !recipients.length) return null;
  const only = recipients.length === 1 ? recipients[0]! : null;

  const send = async (nodeId: string, name: string) => {
    setOpen(false);
    if (fixtureActive("figma")) { notify({ tone: "success", title: `FIXTURE · sent to ${name}` }); return; }
    setSending(true);
    try {
      await sendComments(client, repo, comments, [nodeId], `Failing tests in ${repo.name}`);
      notify({ tone: "success", title: `Sent ${comments.length} ${comments.length === 1 ? "failure" : "failures"} to ${name}` });
    } catch (error: unknown) {
      console.warn("[verify] send failures failed", error instanceof GatewayError ? error.kind : "unknown");
      notify({ tone: "error", title: "Couldn’t send the failures" });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="px-3 pt-1.5 pb-1">
      <Button
        ref={anchor}
        size="sm"
        variant="primary"
        icon={ArrowRight}
        loading={sending}
        onClick={() => (only ? void send(only.id, only.name) : setOpen((was) => !was))}
      >
        {only ? `Send failures to ${only.name}` : "Send failures to…"}
      </Button>
      <Menu label="Send failures to" title="Send to" anchor={anchor} open={open} onClose={() => setOpen(false)}>
        {recipients.map((recipient) => (
          <MenuItem key={recipient.id} lead={recipient.harness ? <AgentMark agent={recipient.harness} size={16} /> : undefined} onSelect={() => void send(recipient.id, recipient.name)}>
            {recipient.name}
          </MenuItem>
        ))}
      </Menu>
    </div>
  );
}

const CI_REASON: Record<Extract<ProjectCi, { state: "unavailable" }>["reason"], { title: string; body: string }> = {
  no_pr: { title: "No pull request", body: "Checks show here once this branch has a PR." },
  gh_missing: { title: "GitHub CLI missing", body: "Install gh on this computer to see checks." },
  gh_unauthenticated: { title: "Sign in to GitHub", body: "Run gh auth login in a terminal on this computer." },
  error: { title: "Checks unavailable", body: "Not a GitHub project, or GitHub didn’t answer." },
};

const RERUN_COPY: Record<Extract<RerunFailed, { state: "unavailable" }>["reason"], string> = {
  no_pr: "This branch has no pull request.",
  no_failed: "No failed runs to rerun.",
  gh_missing: "Install gh on this computer first.",
  gh_unauthenticated: "Sign in to GitHub on this computer first.",
  error: "GitHub didn’t answer. Try again.",
};

function RerunCi({ repo, onDone }: { repo: RepoRef; onDone(): void }) {
  const client = useClient();
  const [busy, setBusy] = useState(false);
  const rerun = async () => {
    if (fixtureActive("figma")) { notify({ tone: "info", title: "FIXTURE · nothing rerun" }); return; }
    setBusy(true);
    try {
      const result = await rerunFailedCi(client, repo);
      if (result.state === "ok") notify({ tone: "success", title: `Rerunning ${result.runs} failed ${result.runs === 1 ? "run" : "runs"}` });
      else notify({ tone: "info", title: RERUN_COPY[result.reason] });
    } catch (error: unknown) {
      console.warn("[verify] rerun ci failed", error instanceof GatewayError ? error.kind : "unknown");
      notify({ tone: "error", title: error instanceof GatewayError && error.kind === "missing" ? "This computer needs an update for that." : "Couldn’t rerun the checks" });
    } finally {
      setBusy(false);
      onDone();
    }
  };
  return <Button size="sm" variant="outline" icon={RotateCw} loading={busy} onClick={() => void rerun()}>Rerun failed</Button>;
}

function CiSection({ repo, ci, onRefresh }: { repo: RepoRef; ci: ProjectCi | null; onRefresh(): void }) {
  if (!ci) return <><SectionHeader title="CI" /><div className="h-12" aria-busy /></>;
  if (ci.state === "unavailable") {
    const copy = CI_REASON[ci.reason];
    return (
      <>
        <SectionHeader title="CI">
          <InfoTip label="About CI checks">{copy.body}</InfoTip>
        </SectionHeader>
        <div className="flex items-center gap-2 px-3 py-2.5">
          <Icon icon={Github} size={14} className="shrink-0 text-text-muted" />
          <span className="type-small text-text-muted">{copy.title}</span>
        </div>
      </>
    );
  }
  const href = pullRequestHref(ci.pr.url);
  const summary = checksSummary(ci.checks.flatMap((check) => (check.state === "skipped" || check.state === "cancelled" ? [] : [{ state: check.state === "pending" ? "queued" as const : check.state }])));
  const failing = summary.tone === "failed";
  return (
    <>
      <SectionHeader title={`CI · PR #${ci.pr.number}`}>
        {failing ? <Pill tone={summary.tone}>{summary.label}</Pill> : null}
        {failing ? <RerunCi repo={repo} onDone={onRefresh} /> : null}
        {href && failing ? <IconButton icon={ExternalLink} label="Open on GitHub" onClick={() => window.open(href, "_blank", "noopener,noreferrer")} /> : null}
        {href && !failing ? <Button size="sm" variant="ghost" icon={ExternalLink} onClick={() => window.open(href, "_blank", "noopener,noreferrer")}>Open on GitHub</Button> : null}
      </SectionHeader>
      {ci.checks.length === 0 ? <p className="type-small px-3 py-2.5 text-text-muted">No checks on this PR yet.</p> : null}
      <div className="flex flex-col py-1">
        {ci.checks.map((check) => <CheckRow key={check.name} check={check} />)}
      </div>
    </>
  );
}

function CheckRow({ check }: { check: CiCheck }) {
  const href = check.url ? pullRequestHref(check.url) ?? (check.url.startsWith("https://github.com/") ? check.url : null) : null;
  const glyph = check.state === "running"
    ? <Spinner size={14} />
    : <Icon icon={check.state === "passed" ? Check : check.state === "failed" ? CircleX : Circle} size={14} className={cx("shrink-0", check.state === "passed" ? "text-status-done" : check.state === "failed" ? "text-status-failed" : "text-text-faint")} />;
  const body = (
    <>
      {glyph}
      <span className="type-body-medium min-w-0 flex-1 truncate text-left text-text-primary">{check.name}</span>
      <span className={cx("type-caption shrink-0", check.state === "failed" ? "text-tint-text-failed" : "text-text-faint")}>{checkMeta(check)}</span>
    </>
  );
  return href ? (
    <button type="button" title="Open on GitHub" onClick={() => window.open(href, "_blank", "noopener,noreferrer")} className="flex h-7 items-center gap-2.5 px-3 hover:bg-surface-hover">{body}</button>
  ) : (
    <div className="flex h-7 items-center gap-2.5 px-3">{body}</div>
  );
}
