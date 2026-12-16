// @vitest-environment jsdom
// Spec 2797 → Catalog → Added from the Matrix 2.0 design file → Work across
// computers, and Protected core: a view may show that a command approval or a
// decision gate is pending, but only the host draws the buttons that answer it.
// Faults caught: an agent filed under the wrong parent, a count or figure that
// does not come from data, a block that draws Approve or Deny buttons that look
// like the host's trust prompt, a status shown in a hard-coded word.
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViewNode } from "@matrix-os/contracts/blackboard";
import { BlockThemeProvider, BlockView, BUILT_IN_BLOCKS } from "../../../packages/blocks/src/index";

afterEach(cleanup);

function show(node: ViewNode, data: Record<string, unknown> = {}, width = 720) {
  const definition = BUILT_IN_BLOCKS.find((block) => block.manifest.type === node.type)!;
  const onEvent = vi.fn();
  const { container } = render(
    <BlockThemeProvider theme={{ preset: "night", status: { words: { working: "busy", "needs-you": "waiting on you" } } }}>
      <BlockView definition={definition} node={node} data={data} status="ready" width={width} onEvent={onEvent} />
    </BlockThemeProvider>,
  );
  return { onEvent, container };
}

const ANSWER_BUTTONS = /approve|deny|allow|reject/i;

const RUN = {
  id: "coord",
  name: "coordinator",
  provider: "claude",
  computer: "Main computer",
  status: "working",
  summary: "plan: 3 workers · 2 done",
  children: [
    { id: "ux", name: "review-ux", provider: "codex", computer: "build-server", status: "done", summary: "2 findings, both fixed" },
    { id: "pr1", name: "split-pr-1", provider: "claude", computer: "Main computer", status: "needs-you", summary: "wants to push release-1" },
    { id: "pr2", name: "split-pr-2", provider: "claude", computer: "build-server", status: "working", summary: "building", children: [{ id: "docs", name: "docs", provider: "opencode", computer: "build-server", status: "done" }] },
  ],
};

describe("agent.tree", () => {
  const tree = [
    { id: "orc", name: "Orchestrator", provider: "claude", computer: "Main computer", status: "working", pinned: true },
    { id: "rel", name: "release-0.1.34", provider: "claude", computer: "Main computer", status: "working", children: [{ id: "pr1", name: "split-pr-1", computer: "Main", status: "needs-you" }, { id: "pr2", name: "split-pr-2", computer: "build-server", status: "working", children: [{ id: "docs", name: "docs", status: "done" }] }] },
    { id: "fix", name: "fix-ci", provider: "codex", status: "idle" },
  ];

  it("nests children under their parents, keeps pinned agents first and counts who needs the owner", () => {
    const { onEvent } = show({ id: "n_tree", type: "agent.tree", actions: { agentSelect: { op: "view.open" } } }, { agents: tree });
    const items = screen.getAllByRole("treeitem");
    expect(items.map((item) => item.getAttribute("aria-label"))).toEqual(["Orchestrator", "release-0.1.34", "split-pr-1", "split-pr-2", "docs", "fix-ci"]);
    expect(items.map((item) => item.getAttribute("aria-level"))).toEqual(["1", "1", "2", "2", "3", "1"]);
    expect(screen.getByText("1 waiting on you")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "docs" }));
    expect(onEvent).toHaveBeenCalledWith("agentSelect", { id: "docs" });
  });

  it("filters by name and keeps the parents of a match", () => {
    show({ id: "n_tree", type: "agent.tree" }, { agents: tree });
    fireEvent.change(screen.getByLabelText("Search agents"), { target: { value: "docs" } });
    expect(screen.getAllByRole("treeitem").map((item) => item.getAttribute("aria-label"))).toEqual(["release-0.1.34", "split-pr-2", "docs"]);
  });
});

describe("agent.children", () => {
  it("draws one card per child with its status word and marks the one waiting on the owner", () => {
    const { onEvent } = show(
      { id: "n_kids", type: "agent.children", actions: { agentSelect: { op: "view.open" } } },
      { children: [{ id: "ux", name: "review-ux", provider: "codex", computer: "build-server", status: "done", summary: "result returned" }, { id: "pr1", name: "split-pr-1", status: "needs-you", summary: "wants to run pnpm install" }] },
    );
    const waiting = screen.getByRole("button", { name: "split-pr-1" });
    expect(waiting.textContent).toContain("waiting on you");
    expect(waiting.getAttribute("data-status")).toBe("needs-you");
    expect(waiting.textContent).not.toMatch(ANSWER_BUTTONS);
    fireEvent.click(waiting);
    expect(onEvent).toHaveBeenCalledWith("agentSelect", { row: expect.objectContaining({ id: "pr1" }) });
  });
});

describe("pr.card", () => {
  it("shows the pull request, its checks and diff stats from data and links only to web addresses", () => {
    show({ id: "n_pr", type: "pr.card" }, { pr: { number: 4201, title: "Window leases and risk classifier", from: "release-d1", to: "main", agent: "review-ux", commit: "b-7f3a", added: 412, removed: 38, files: 9, url: "javascript:alert(1)", checks: [{ name: "review 5/5", status: "done" }, { name: "CI", status: "failed" }] } });
    const card = screen.getByRole("article", { name: "Window leases and risk classifier" });
    expect(card.textContent).toContain("#4201");
    expect(card.textContent).toContain("release-d1 → main");
    expect(card.textContent).toContain("+412 −38 · 9 files");
    expect(within(screen.getByRole("list", { name: "Checks" })).getAllByRole("listitem").map((item) => item.getAttribute("data-status"))).toEqual(["done", "failed"]);
    expect(card.querySelector("a")).toBeNull();
  });
});

describe("links.panel", () => {
  it("groups children, results and backlinks and opens each", () => {
    const { onEvent } = show(
      { id: "n_links", type: "links.panel", actions: { open: { op: "view.open" } } },
      { children: [{ id: "ux", title: "review-ux" }], results: [{ id: "plan", title: "plan.md" }], backlinks: [{ id: "brain", title: "Brain · Release 0.1.34" }] },
    );
    expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual(["Children", "Results on this page", "Backlinks"]);
    fireEvent.click(screen.getByRole("button", { name: "plan.md" }));
    expect(onEvent).toHaveBeenCalledWith("open", { row: { id: "plan", title: "plan.md" } });
  });
});

describe("run.graph", () => {
  it("draws the coordinator above its workers across computers, without answer buttons", () => {
    const { onEvent } = show({ id: "n_run", type: "run.graph", actions: { nodeSelect: { op: "view.open" } } }, { run: RUN });
    const items = screen.getAllByRole("treeitem");
    expect(items.map((item) => item.getAttribute("aria-label"))).toEqual(["coordinator", "review-ux", "split-pr-1", "split-pr-2", "docs"]);
    expect(items.map((item) => item.getAttribute("aria-level"))).toEqual(["1", "2", "2", "2", "3"]);
    const waiting = screen.getByRole("button", { name: "split-pr-1" });
    expect(waiting.textContent).toContain("waiting on you");
    expect(screen.queryAllByRole("button").filter((button) => ANSWER_BUTTONS.test(button.textContent ?? ""))).toEqual([]);
    fireEvent.click(waiting);
    expect(onEvent).toHaveBeenCalledWith("nodeSelect", { id: "pr1" });
  });
});

describe("run.log", () => {
  it("lists log lines with their times and offers Pause all only when the view wires it", () => {
    show({ id: "n_log", type: "run.log", props: { title: "Coordinator log" } }, { entries: [{ at: "2026-12-15T09:12:00Z", text: "dispatched review-ux to build-server" }] });
    expect(screen.getByRole("log").textContent).toContain("09:12");
    expect(screen.getByRole("log").textContent).toContain("dispatched review-ux to build-server");
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    const { onEvent } = show({ id: "n_log", type: "run.log", actions: { pause: { op: "runs.pause" } } }, { entries: [{ at: "2026-12-15T09:12:00Z", text: "x" }] });
    fireEvent.click(screen.getByRole("button", { name: "Pause all" }));
    expect(onEvent).toHaveBeenCalledWith("pause", {});
  });
});

describe("handoff.card", () => {
  it("shows who handed work to whom, on which computers", () => {
    show({ id: "n_hand", type: "handoff.card" }, { handoff: { from: { name: "review-ux", computer: "build-server", status: "done" }, to: { name: "split-pr-1", computer: "Main computer", status: "working" }, summary: "Passed findings and the branch." } });
    const parties = within(screen.getByRole("list", { name: "From and to" })).getAllByRole("listitem");
    expect(parties.map((party) => party.textContent)).toEqual(["review-ux · build-server", "split-pr-1 · Main computer"]);
    expect(screen.getByText("Passed findings and the branch.")).toBeTruthy();
  });
});

describe("computer.list", () => {
  it("counts online and unavailable computers from data and opens one", () => {
    const { onEvent } = show(
      { id: "n_comp", type: "computer.list", actions: { computerSelect: { op: "view.open" } } },
      { computers: [{ id: "main", name: "Main computer", summary: "this computer", online: true, agents: 6 }, { id: "build", name: "build-server", summary: "cloud", online: true, agents: 4 }, { id: "old", name: "Old laptop", online: false, lastSeen: "2026-12-14T10:00:00Z" }] },
    );
    expect(screen.getByText("2 online · 1 unavailable")).toBeTruthy();
    const main = screen.getByRole("button", { name: "Main computer" });
    expect(main.textContent).toContain("this computer · 6 agents");
    expect(screen.getByRole("button", { name: "Old laptop" }).textContent).toContain("unavailable");
    fireEvent.click(main);
    expect(onEvent).toHaveBeenCalledWith("computerSelect", { row: expect.objectContaining({ id: "main" }) });
  });
});

describe("computer.tabs and page.tabs", () => {
  it("switch computers with real tabs", () => {
    const { onEvent } = show({ id: "n_ct", type: "computer.tabs" }, { computers: [{ id: "main", name: "Main computer" }, { id: "build", name: "build-server" }], current: "main" });
    expect(screen.getByRole("tab", { name: "Main computer" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: "build-server" }));
    expect(onEvent).toHaveBeenCalledWith("change", { id: "build" });
  });

  it("show where the page is and switch between page, terminal, files and changes", () => {
    const { onEvent } = show({ id: "n_pt", type: "page.tabs" }, { trail: ["Release 0.1.34", "Main computer", "release-0.1.34"] });
    expect(screen.getByRole("navigation", { name: "Where this is" }).textContent).toContain("Release 0.1.34/Main computer/release-0.1.34");
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Page", "Terminal", "Files", "Changes"]);
    fireEvent.click(screen.getByRole("tab", { name: "Changes" }));
    expect(onEvent).toHaveBeenCalledWith("change", { value: "changes" });
  });
});

describe("status.bar", () => {
  it("counts computers and agents from data in the owner's status words", () => {
    show(
      { id: "n_bar", type: "status.bar" },
      { computers: [{ online: true }, { online: true }, { online: false }], agents: [{ status: "working" }, { status: "needs-you" }, { status: "working" }, { status: "done" }], branch: "fix-ci" },
    );
    const bar = screen.getByRole("contentinfo");
    expect(bar.textContent).toContain("2 online · 1 unavailable");
    expect(bar.textContent).toContain("fix-ci");
    expect(bar.textContent).toContain("2 busy");
    expect(bar.textContent).toContain("1 waiting on you");
  });
});

describe("chat.command (host-drawn trust prompt)", () => {
  it("shows the pending command as text and routes the owner to the host prompt instead of answering", () => {
    const { onEvent } = show(
      { id: "n_cmd", type: "chat.command", actions: { review: { op: "view.open" } } },
      { command: { id: "cmd_1", agent: "split-pr-1", command: "<img src=x onerror=alert(1)> pnpm install --frozen-lockfile", status: "needs-you", project: "matrix-os", computer: "Main computer", choices: ["Approve", "Approve for this chat", "Deny"] } },
    );
    const card = screen.getByRole("article", { name: "split-pr-1 wants to run a command" });
    expect(card.querySelector("img")).toBeNull();
    expect(card.querySelector("code")?.textContent).toContain("pnpm install --frozen-lockfile");
    expect(within(card).getAllByRole("button").map((button) => button.textContent)).toEqual(["Review"]);
    expect(card.textContent).not.toMatch(/approve for this chat|deny/i);
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(onEvent).toHaveBeenCalledWith("review", { id: "cmd_1" });
  });
});

describe("decision.gate (host-drawn trust prompt)", () => {
  it("lists the options workers proposed but leaves choosing to the host", () => {
    show(
      { id: "n_gate", type: "decision.gate" },
      { gate: { id: "gate_1", title: "migration plan", summary: "Workers disagree. Pick one.", status: "needs-you", options: [{ id: "a", label: "Migrate in place", by: "split-pr-1" }, { id: "b", label: "New table, then backfill", by: "review-ux" }] } },
    );
    const options = within(screen.getByRole("list", { name: "Options" })).getAllByRole("listitem");
    expect(options.map((option) => option.textContent)).toEqual(["AMigrate in placesplit-pr-1", "BNew table, then backfillreview-ux"]);
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryAllByRole("radio")).toEqual([]);
  });
});
