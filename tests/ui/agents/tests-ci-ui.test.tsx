// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectCi, ProjectTestRun, ProjectTestsState, RerunFailedCiResponse } from "@matrix-os/contracts/agents-orchestration";
import { TestsCiTab } from "../../../packages/ui/src/agents/TestsCiTab";
import { checkDetail, failureTitle, runSummary } from "../../../packages/ui/src/agents/tests-ci-model";
import type { AgentsClient } from "../../../packages/ui/src/agents/agents-client";

const RUN: ProjectTestRun = {
  id: "00000000-0000-4000-8000-000000000201", state: "done", failedOnly: false, command: ["pnpm", "test"], framework: "vitest",
  startedAt: "2026-12-08T05:00:00.000Z", finishedAt: "2026-12-08T05:00:07.000Z", exitCode: 1, passed: 214, failed: 2,
  failures: [
    { file: "tests/attach.test.ts", name: "attach > resumes after close", message: "AssertionError: expected 200 to be 500", line: 42 },
    { file: null, name: "events > replays missed events", message: "Error: Test timed out in 5000ms.", line: null },
  ],
  moreFailures: 3,
  passedFiles: [{ file: "tests/reconnect.test.ts", tests: 18, durationMs: 812 }],
};
const CI: ProjectCi = {
  state: "ok", pr: { number: 3761, url: "https://github.com/o/r/pull/3761" },
  checks: [
    { name: "build", state: "passed", startedAt: "2026-12-08T05:00:00.000Z", completedAt: "2026-12-08T05:01:12.000Z", url: null },
    { name: "unit", state: "failed", startedAt: null, completedAt: null, url: null },
    { name: "e2e", state: "running", startedAt: "2026-12-08T04:56:00.000Z", completedAt: null, url: null },
  ],
};

function fakeClient(state: ProjectTestsState, ci: ProjectCi = CI) {
  const projectTests = {
    state: vi.fn(async () => state),
    run: vi.fn(async (_path: string, failedOnly: boolean) => ({ ...RUN, state: "running" as const, failedOnly })),
    ci: vi.fn(async () => ci),
    rerunFailedCi: vi.fn(async (): Promise<RerunFailedCiResponse> => ({ state: "ok", runs: 1 })),
  };
  return { client: { projectTests } as unknown as AgentsClient, projectTests };
}
const context = (projectPath: string | null, openFile = vi.fn()) => ({ computerId: "computer:primary", projectPath, activeTab: null, openFile });

describe("Tests & CI tab (83.8)", () => {
  afterEach(cleanup);

  it("summaries never claim a pass they did not see", () => {
    const now = Date.parse("2026-12-08T05:00:00.000Z");
    expect(runSummary(RUN)).toBe("214 passed, 2 failed");
    expect(runSummary({ ...RUN, failed: 0 })).toBe("214 passed");
    expect(runSummary({ ...RUN, passed: null, failed: null, exitCode: 0 })).toBe("Finished · exit 0 (no test summary found)");
    expect(runSummary({ ...RUN, state: "timed_out" })).toBe("Timed out after 15 min");
    expect(runSummary({ ...RUN, state: "failed_to_start" })).toBe("Could not start the test command");
    expect(failureTitle(RUN.failures[0]!)).toBe("attach.test.ts › resumes after close");
    expect(failureTitle(RUN.failures[1]!)).toBe("events › replays missed events");
    expect(checkDetail(CI.state === "ok" ? CI.checks[0]! : null!, now)).toBe("1m 12s");
    expect(checkDetail(CI.state === "ok" ? CI.checks[2]! : null!, now)).toBe("running · 4 min");
    expect(checkDetail(CI.state === "ok" ? CI.checks[1]! : null!, now)).toBe("failed");
  });

  it("asks for a project when the active tab has none", () => {
    const { client } = fakeClient({ command: null, latest: null });
    render(<TestsCiTab context={context(null)} client={() => client} />);
    expect(screen.getByText("Open a project to see its tests")).toBeInTheDocument();
  });

  it("shows the run, opens a failure at its line, and re-runs only the failed tests", async () => {
    const openFile = vi.fn();
    const { client, projectTests } = fakeClient({ command: ["pnpm", "test"], latest: RUN });
    render(<TestsCiTab context={context("/home/matrix/home/projects/app", openFile)} client={() => client} />);
    expect(await screen.findByText("Local · 214 passed, 2 failed")).toBeInTheDocument();
    // Figma 3h.3 failure block: the test's name, then "at file:line" opens it.
    expect(screen.getByText("› resumes after close")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open attach.test.ts › resumes after close" })).toHaveTextContent("at attach.test.ts:42");
    expect(screen.getByText("and 3 more failures")).toBeInTheDocument();
    expect(screen.getByText("18 tests · 0.8 s")).toBeInTheDocument();
    const opens = screen.getAllByRole("button", { name: /^Open/ });
    expect(opens).toHaveLength(1);
    fireEvent.click(opens[0]!);
    expect(openFile).toHaveBeenCalledWith("/home/matrix/home/projects/app/tests/attach.test.ts", { line: 42 });
    fireEvent.click(screen.getByRole("button", { name: "Re-run failed" }));
    await waitFor(() => expect(projectTests.run).toHaveBeenCalledWith("/home/matrix/home/projects/app", true));
    expect(await screen.findByText(/Running tests/)).toBeInTheDocument();
    expect(await screen.findByText("Checks · PR #3761")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Open on GitHub/ })).toHaveAttribute("href", "https://github.com/o/r/pull/3761");
    expect(screen.getByText("1m 12s")).toBeInTheDocument();
  });

  it("says what is missing instead of an empty pass: no command, no PR, no gh login", async () => {
    const { client } = fakeClient({ command: null, latest: null }, { state: "unavailable", reason: "gh_unauthenticated" });
    render(<TestsCiTab context={context("projects/app")} client={() => client} />);
    expect(await screen.findByText("No test command found")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Run tests" })).toBeNull();
    expect(await screen.findByText("Run gh auth login in a terminal to see CI")).toBeInTheDocument();
  });

  // Figma 3h.3: failing PR checks offer "Rerun failed checks"; it shows a pending state, says what happened,
  // and re-reads CI. Faults detected: no CI rerun, a double request on a double click, an error shown as success.
  it("reruns the PR's failed checks with a pending state and re-reads CI", async () => {
    const { client, projectTests } = fakeClient({ command: ["pnpm", "test"], latest: RUN });
    let answer: (value: RerunFailedCiResponse) => void = () => undefined;
    projectTests.rerunFailedCi.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    render(<TestsCiTab context={context("projects/app")} client={() => client} />);
    fireEvent.click(await screen.findByRole("button", { name: "Rerun failed checks" }));
    const pending = screen.getByRole("button", { name: "Rerunning checks…" });
    expect(pending).toBeDisabled();
    fireEvent.click(pending);
    expect(projectTests.rerunFailedCi).toHaveBeenCalledOnce();
    expect(projectTests.rerunFailedCi).toHaveBeenCalledWith("projects/app");
    const reads = projectTests.ci.mock.calls.length;
    await act(async () => answer({ state: "ok", runs: 2 }));
    expect(screen.getByRole("status")).toHaveTextContent("Rerunning 2 workflows on GitHub");
    await waitFor(() => expect(projectTests.ci.mock.calls.length).toBe(reads + 1));

    projectTests.rerunFailedCi.mockResolvedValueOnce({ state: "unavailable", reason: "gh_unauthenticated" });
    fireEvent.click(screen.getByRole("button", { name: "Rerun failed checks" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Run gh auth login in a terminal to rerun checks");
    projectTests.rerunFailedCi.mockRejectedValueOnce(new Error("HTTP 503"));
    fireEvent.click(screen.getByRole("button", { name: "Rerun failed checks" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Couldn't rerun the checks. Try again."));
  });

  it("offers no CI rerun when no check failed", async () => {
    const { client } = fakeClient({ command: ["pnpm", "test"], latest: RUN }, { ...CI, checks: [CI.state === "ok" ? CI.checks[0]! : (undefined as never)] });
    render(<TestsCiTab context={context("projects/app")} client={() => client} />);
    expect(await screen.findByText("Checks · PR #3761")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rerun failed checks" })).toBeNull();
  });
});
