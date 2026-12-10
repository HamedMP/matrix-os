// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SourceControlView } from "../../../packages/ui/src/source-control/SourceControlView.js";
import { createFixtureSourceControlPort, SOURCE_CONTROL_FIXTURE_STATUS } from "../../../packages/ui/src/source-control/source-control-port.js";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const changes = () => within(screen.getByRole("list", { name: "Changes" })).getAllByRole("listitem");

// Fault: the 3h.1 toolbar or Changes list misreports the branch, totals, statuses or counts.
it("shows the branch, totals and every changed file with status and counts (Figma 3h.1)", async () => {
  render(<SourceControlView port={createFixtureSourceControlPort()} />);
  await waitFor(() => expect(changes()).toHaveLength(3));
  const toolbar = screen.getByRole("toolbar", { name: "Diff" });
  expect(within(toolbar).getByText("fix-ci")).toBeTruthy();
  expect(within(toolbar).getByText("vs origin/main")).toBeTruthy();
  expect(within(toolbar).getByText("3 files · +18 −4")).toBeTruthy();
  const [first, second] = changes();
  expect(within(first!).getByText("reconnect.ts")).toBeTruthy();
  expect(within(first!).getByText("+3")).toBeTruthy();
  expect(within(first!).getByText("−2")).toBeTruthy();
  expect(within(first!).getByTitle("Modified").textContent).toBe("M");
  expect(within(second!).getByTitle("Added").textContent).toBe("A");
  expect(within(second!).getByText("+12")).toBeTruthy();
  expect(screen.getByText("No PR yet for fix-ci")).toBeTruthy();
  // The first file opens with its hunk; the others stay collapsed until selected.
  const diff = await screen.findByRole("region", { name: "Diff of packages/gateway/src/terminal/reconnect.ts" });
  expect(within(diff).getByText("@@ -38,6 +38,7 @@ export function attach")).toBeTruthy();
  expect(within(diff).getByText("const socket = connect(url);", { exact: false }).closest("[data-kind]")?.getAttribute("data-kind")).toBe("del");
  expect(within(diff).getByText("const timer = deps.timer ?? setTimeout;", { exact: false }).closest("[data-kind]")?.getAttribute("data-kind")).toBe("add");
  expect(screen.queryByRole("region", { name: "Diff of packages/gateway/src/terminal/reconnect-timer.ts" })).toBeNull();
});

// Fault: selecting a file in Changes leaves its diff collapsed.
it("selecting a file shows its diff", async () => {
  render(<SourceControlView port={createFixtureSourceControlPort()} />);
  await waitFor(() => expect(changes()).toHaveLength(3));
  fireEvent.click(within(changes()[1]!).getByRole("button", { name: "reconnect-timer.ts" }));
  const diff = await screen.findByRole("region", { name: "Diff of packages/gateway/src/terminal/reconnect-timer.ts" });
  expect(within(diff).getByText("export type Timer = (run: () => void, ms: number) => unknown;")).toBeTruthy();
  expect(within(changes()[1]!).getByRole("button", { name: "reconnect-timer.ts" }).getAttribute("aria-current")).toBe("true");
});

// Fault: Split mode drops the removed side or misaligns pairs.
it("switches to a split view that pairs removed and added lines", async () => {
  render(<SourceControlView port={createFixtureSourceControlPort()} />);
  const diff = await screen.findByRole("region", { name: "Diff of packages/gateway/src/terminal/reconnect.ts" });
  fireEvent.click(screen.getByRole("radio", { name: "Split" }));
  const row = within(diff).getByText("const socket = connect(url);", { exact: false }).closest("[data-split-row]");
  expect(row?.textContent).toContain("const socket = connect(url, { signal: deps.signal });");
});

// Fault: an empty message commits, or Commit ignores the typed message.
it("disables Commit with an empty message and commits every file with the message", async () => {
  const port = createFixtureSourceControlPort();
  const commit = vi.spyOn(port, "commit");
  render(<SourceControlView port={port} />);
  await waitFor(() => expect(changes()).toHaveLength(3));
  const button = screen.getByRole("button", { name: "Commit 3 files" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.change(screen.getByRole("textbox", { name: "Commit message" }), { target: { value: "fix(terminal): wait for close before reconnecting" } });
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  await waitFor(() => expect(commit).toHaveBeenCalledWith("fix(terminal): wait for close before reconnecting", undefined));
  expect((await screen.findAllByText("No changes")).length).toBeGreaterThan(0);
});

// Fault: "Ask claude" offers itself without a backend, or does not fill the message.
it("fills the message from the agent suggestion", async () => {
  render(<SourceControlView port={createFixtureSourceControlPort()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Ask claude to write the message" }));
  await waitFor(() => expect((screen.getByRole("textbox", { name: "Commit message" }) as HTMLTextAreaElement).value)
    .toBe("fix(terminal): wait for close before reconnecting"));
});

// 3h.1 "Ask claude to write the message" (launch scope): a second click stops a running draft without an error,
// leaving the box as it was; leaving the view stops it too.
it("stops a running draft on a second click or when the view closes", async () => {
  const signals: AbortSignal[] = [];
  const port = { ...createFixtureSourceControlPort(), suggestCommitMessage: vi.fn((options?: { signal?: AbortSignal }) => new Promise<string>((_done, fail) => {
    signals.push(options!.signal!);
    options!.signal!.addEventListener("abort", () => fail(new DOMException("Aborted", "AbortError")));
  })) };
  const { unmount } = render(<SourceControlView port={port} />);
  const ask = await screen.findByRole("button", { name: "Ask claude to write the message" });
  fireEvent.click(ask);
  const stop = await screen.findByRole("button", { name: "Stop writing the message" });
  fireEvent.click(stop);
  await screen.findByRole("button", { name: "Ask claude to write the message" });
  expect(signals[0]!.aborted).toBe(true);
  expect(screen.queryByRole("alert")).toBeNull();
  expect((screen.getByRole("textbox", { name: "Commit message" }) as HTMLTextAreaElement).value).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Ask claude to write the message" }));
  await screen.findByRole("button", { name: "Stop writing the message" });
  unmount();
  expect(signals[1]!.aborted).toBe(true);
});

// t1jb: the button names the owner's actual default, is disabled with the reason when nothing can draft, and is
// gone when this computer cannot draft at all.
it("names the drafting agent, or disables the button with a reason, or hides it", async () => {
  const base = createFixtureSourceControlPort();
  const { unmount } = render(<SourceControlView port={{ ...base, getDraftAgent: async () => ({ ready: true, label: "codex" }) }} />);
  expect(await screen.findByRole("button", { name: "Ask codex to write the message" })).toBeTruthy();
  unmount();
  const second = render(<SourceControlView port={{ ...base, getDraftAgent: async () => ({ ready: false, label: null }) }} />);
  const disabled = await screen.findByRole("button", { name: "Ask Matrix to write the message" });
  expect((disabled as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("Set a Matrix AI default in Settings to draft messages.")).toBeTruthy();
  second.unmount();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  render(<SourceControlView port={{ ...base, getDraftAgent: async () => { throw new Error("unavailable"); } }} />);
  await screen.findByRole("button", { name: /Commit 3 files/ });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByRole("button", { name: /to write the message$/ })).toBeNull();
});

// t1jb: the disabled hint names what is missing, from the lookup's reason (WS-5 phase B), never a stale guess.
it.each([
  [{ reason: "sign_in", harness: "claude" }, "Sign in to Claude to draft messages."],
  [{ reason: "sign_in", harness: null }, "Sign in to your AI account to draft messages."],
  [{ reason: "not_funded", harness: "matrix" }, "Add Matrix AI credit to draft messages."],
  [{ reason: "no_default", harness: null }, "Choose a default AI in Settings to draft messages."],
  [{ reason: "unsupported", harness: "pi" }, "Pi can't draft messages yet. Choose another default in Settings."],
  [{ reason: "unsupported", harness: "openclaw" }, "OpenClaw can't draft messages yet. Choose another default in Settings."],
  [{ reason: "sign_in", harness: "hermes" }, "Sign in to Hermes to draft messages."],
  [{ reason: "unavailable", harness: null }, "Drafting messages is unavailable right now."],
] as const)("says why drafting is off: %o", async (why, copy) => {
  render(<SourceControlView port={{ ...createFixtureSourceControlPort(), getDraftAgent: async () => ({ ready: false, label: null, ...why }) }} />);
  expect(await screen.findByText(copy)).toBeTruthy();
});

// Fault (vacuous truth): a clean branch shows an empty diff area with Commit still offered.
it("shows the empty state when there are no changes", async () => {
  render(<SourceControlView port={createFixtureSourceControlPort({ status: { ...SOURCE_CONTROL_FIXTURE_STATUS, files: [] } })} />);
  expect((await screen.findAllByText("No changes")).length).toBeGreaterThan(0);
  expect(screen.queryByRole("button", { name: /^Commit/ })).toBeNull();
});

// Fault: committing every file hides Push, so the committed work can never leave the computer.
it("keeps Push after committing everything while the branch is ahead", async () => {
  const port = createFixtureSourceControlPort();
  const push = vi.spyOn(port, "push");
  render(<SourceControlView port={port} />);
  await waitFor(() => expect(changes()).toHaveLength(3));
  fireEvent.change(screen.getByRole("textbox", { name: "Commit message" }), { target: { value: "fix(terminal): wait for close" } });
  fireEvent.click(screen.getByRole("button", { name: "Commit 3 files" }));
  await waitFor(() => expect(screen.getByLabelText("3 ahead, 0 behind")).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Push" }));
  await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByLabelText("0 ahead, 0 behind")).toBeTruthy());
});

// Fault: a created PR is a dead label, or a non-GitHub / non-https URL from the port becomes a link.
it("links a created draft PR to GitHub only when the URL is https on github.com", async () => {
  render(<SourceControlView port={createFixtureSourceControlPort()} />);
  await waitFor(() => expect(changes()).toHaveLength(3));
  fireEvent.click(screen.getByRole("button", { name: "Create draft PR" }));
  const link = await screen.findByRole("link", { name: "Open #1 on GitHub" });
  expect(link.getAttribute("href")).toMatch(/^https:\/\/github\.com\//);
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  expect(screen.getByText("Draft")).toBeTruthy();
});

it("shows an unsafe PR URL as text only", async () => {
  const status = { ...SOURCE_CONTROL_FIXTURE_STATUS, pullRequest: { number: 7, title: "fix-ci", url: "javascript:alert(1)", draft: false } };
  render(<SourceControlView port={createFixtureSourceControlPort({ status })} />);
  await waitFor(() => expect(changes()).toHaveLength(3));
  expect(screen.getByText("#7 fix-ci")).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.queryByText("Draft")).toBeNull();
});

// Fault: the Source control tab's failed load is a dead end with an empty sidebar.
it("offers Try again in the Source control tab after a failed load", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const healthy = createFixtureSourceControlPort();
  let fail = true;
  const port = { ...healthy, getStatus: () => (fail ? Promise.reject(new Error("offline")) : healthy.getStatus()) };
  render(<SourceControlView port={port} />);
  const retry = await screen.findByRole("button", { name: "Try again" });
  fail = false;
  fireEvent.click(retry);
  await waitFor(() => expect(changes()).toHaveLength(3));
});

// Fault (QA 74ef1ae420 receipt): the Source control tab offered Push for a repo with no remote.
it("hides Push in the Source control tab when the repo can't push", async () => {
  const base = createFixtureSourceControlPort();
  const status = await base.getStatus();
  render(<SourceControlView port={{ ...base, getStatus: async () => ({ ...status, sync: { push: false, pull: false } }) }} />);
  await screen.findAllByText(/reconnect/);
  expect(screen.queryByRole("button", { name: "Push" })).toBeNull();
});

// Fault: "Create draft PR" shows for a project that can't open one (not on GitHub, no remote).
it("offers Create draft PR only when a PR can be opened", async () => {
  const base = createFixtureSourceControlPort();
  const status = await base.getStatus();
  const { unmount } = render(<SourceControlView port={{ ...base, getStatus: async () => ({ ...status, pullRequest: null, sync: { push: true, pull: true, pullRequest: false } }) }} />);
  await screen.findAllByText(/reconnect/);
  expect(screen.queryByRole("button", { name: /Create draft PR/ })).toBeNull();
  unmount();
  render(<SourceControlView port={{ ...base, getStatus: async () => ({ ...status, pullRequest: null, sync: { push: true, pull: true, pullRequest: true } }) }} />);
  expect(await screen.findByRole("button", { name: /Create draft PR/ })).toBeTruthy();
});
