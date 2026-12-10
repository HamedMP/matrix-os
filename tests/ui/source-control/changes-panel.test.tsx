// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SourceControlChangesPanel } from "../../../packages/ui/src/source-control/SourceControlChangesPanel.js";
import {
  createFixtureSourceControlPort,
  SOURCE_CONTROL_PANEL_FIXTURE_STATUS,
  type SourceControlPort,
} from "../../../packages/ui/src/source-control/source-control-port.js";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const panelPort = () => createFixtureSourceControlPort({ status: SOURCE_CONTROL_PANEL_FIXTURE_STATUS });
const rows = () => within(screen.getByRole("list", { name: "Changed files" })).getAllByRole("listitem");

// Fault: the 83.7 list drops a file, shows the wrong status letter or the wrong line counts.
it("lists every changed file with its status letter and line counts (Figma 83.7)", async () => {
  render(<SourceControlChangesPanel port={panelPort()} />);
  await waitFor(() => expect(rows()).toHaveLength(3));
  expect(screen.getByText("fix-ci · 2 ahead of main")).toBeTruthy();
  const [first, second, third] = rows();
  expect(within(first!).getByTitle("Modified").textContent).toBe("M");
  expect(within(first!).getByText("packages/gateway/src/terminal/reconnect.ts")).toBeTruthy();
  expect(within(first!).getByText("+2")).toBeTruthy();
  expect(within(first!).getByText("−1")).toBeTruthy();
  expect(within(second!).getByTitle("Added").textContent).toBe("A");
  expect(within(second!).getByText("+18")).toBeTruthy();
  expect(within(third!).getByText("CHANGELOG.md")).toBeTruthy();
  expect(screen.getByText("Click a file for diff.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Commit 3 files" })).toBeTruthy();
});

// Fault: clicking a file does nothing, or shows another file's diff.
it("shows the selected file's diff with added and removed lines", async () => {
  render(<SourceControlChangesPanel port={panelPort()} />);
  await waitFor(() => expect(rows()).toHaveLength(3));
  fireEvent.click(screen.getByRole("button", { name: "CHANGELOG.md" }));
  const diff = await screen.findByRole("region", { name: "Diff of CHANGELOG.md" });
  expect(within(diff).getByText("- Terminal reconnect waits for the socket to close.").closest("[data-kind]")?.getAttribute("data-kind")).toBe("add");
  expect(screen.queryByText("Click a file for diff.")).toBeNull();
});

// Fault: an empty message commits, or the switched-off file is committed anyway.
it("disables Commit until there is a message, then commits only the switched-on files", async () => {
  const port = panelPort();
  const commit = vi.spyOn(port, "commit");
  render(<SourceControlChangesPanel port={port} />);
  await waitFor(() => expect(rows()).toHaveLength(3));
  const button = () => screen.getByRole("button", { name: /^Commit \d files?$/ }) as HTMLButtonElement;
  expect(button().disabled).toBe(true);
  fireEvent.change(screen.getByRole("textbox", { name: "Commit message" }), { target: { value: "   " } });
  expect(button().disabled).toBe(true);
  fireEvent.click(screen.getByRole("switch", { name: "Include CHANGELOG.md" }));
  expect(button().textContent).toBe("Commit 2 files");
  fireEvent.change(screen.getByRole("textbox", { name: "Commit message" }), { target: { value: "Wait for close before reconnecting" } });
  expect(button().disabled).toBe(false);
  fireEvent.click(button());
  await waitFor(() => expect(commit).toHaveBeenCalledWith("Wait for close before reconnecting", {
    paths: ["packages/gateway/src/terminal/reconnect.ts", "packages/gateway/src/terminal/reconnect.test.ts"],
  }));
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect((screen.getByRole("textbox", { name: "Commit message" }) as HTMLInputElement).value).toBe("");
});

// Fault (vacuous truth): a clean branch renders an empty list with a live Commit button.
it("shows the empty state when there are no changes", async () => {
  render(<SourceControlChangesPanel port={createFixtureSourceControlPort({ status: { ...SOURCE_CONTROL_PANEL_FIXTURE_STATUS, files: [] } })} />);
  expect(await screen.findByText("No changes")).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Changed files" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Commit/ })).toBeNull();
});

// Fault: a failing backend leaks its raw error or leaves a spinner forever.
it("shows a generic error when the status cannot load", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const port: SourceControlPort = {
    getStatus: () => Promise.reject(new Error("fatal: not a git repository: /home/matrix/home")),
    getDiff: () => Promise.reject(new Error("unused")),
    commit: () => Promise.reject(new Error("unused")),
  };
  render(<SourceControlChangesPanel port={port} />);
  expect(await screen.findByText("Couldn't load changes")).toBeTruthy();
  expect(screen.queryByText(/not a git repository/)).toBeNull();
});

// Fault: the panel commits but never offers Push, so commits made here can't leave the computer.
it("offers Push while the branch is ahead, also after committing everything", async () => {
  const port = panelPort();
  const push = vi.spyOn(port, "push");
  render(<SourceControlChangesPanel port={port} />);
  await waitFor(() => expect(rows()).toHaveLength(3));
  fireEvent.change(screen.getByRole("textbox", { name: "Commit message" }), { target: { value: "Wait for close before reconnecting" } });
  fireEvent.click(screen.getByRole("button", { name: "Commit 3 files" }));
  await waitFor(() => expect(screen.getByText("fix-ci · 3 ahead of main")).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Push" }));
  await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Push" })).toBeNull());
});

// Fault: a failed load is a dead end; the only way out is reloading the whole app.
it("offers Try again after a failed load and recovers when the computer answers", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const healthy = panelPort();
  let fail = true;
  const port: SourceControlPort = { ...healthy, getStatus: () => (fail ? Promise.reject(new Error("offline")) : healthy.getStatus()) };
  render(<SourceControlChangesPanel port={port} />);
  const retry = await screen.findByRole("button", { name: "Try again" });
  fail = false;
  fireEvent.click(retry);
  await waitFor(() => expect(rows()).toHaveLength(3));
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

// Fault (QA 02:27): a project folder that isn't a git repo reads as "Check that this computer is online".
it("says the project isn't a Git repository instead of a generic load error", async () => {
  const { SourceControlPortError } = await import("../../../packages/ui/src/source-control/gateway-source-control-port.js");
  const { createFixtureSourceControlPort } = await import("../../../packages/ui/src/source-control/source-control-port.js");
  const port = { ...createFixtureSourceControlPort(), getStatus: () => Promise.reject(new SourceControlPortError("not_a_repository")) };
  render(<SourceControlChangesPanel port={port} />);
  expect(await screen.findByText("This project isn't a Git repository")).toBeTruthy();
  expect(screen.getByText("Run git init in its folder to see its changes here.")).toBeTruthy();
  expect(screen.queryByText("Check that this computer is online.")).toBeNull();
});

// Fault (QA 74ef1ae420 receipt): a local repo with no remote still offered Pull/Push, which can only fail.
it("offers Push and Pull only when the repo can sync", async () => {
  const base = createFixtureSourceControlPort({ status: SOURCE_CONTROL_PANEL_FIXTURE_STATUS });
  const status = await base.getStatus();
  const local = { ...base, getStatus: async () => ({ ...status, sync: { push: false, pull: false } }) };
  const { unmount } = render(<SourceControlChangesPanel port={local} />);
  await screen.findByText(/ahead of main/);
  expect(screen.queryByRole("button", { name: "Pull" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Push" })).toBeNull();
  unmount();
  render(<SourceControlChangesPanel port={{ ...base, getStatus: async () => ({ ...status, sync: { push: true, pull: true } }) }} />);
  expect(await screen.findByRole("button", { name: "Pull" })).toBeTruthy();
});

it("offers Commit and open PR only when a PR can be opened", async () => {
  const base = createFixtureSourceControlPort({ status: SOURCE_CONTROL_PANEL_FIXTURE_STATUS });
  const status = await base.getStatus();
  render(<SourceControlChangesPanel port={{ ...base, getStatus: async () => ({ ...status, pullRequest: null, sync: { push: true, pull: true, pullRequest: false } }) }} />);
  await screen.findByText(/ahead of main/);
  expect(screen.queryByRole("button", { name: /Commit and open PR/ })).toBeNull();
});
