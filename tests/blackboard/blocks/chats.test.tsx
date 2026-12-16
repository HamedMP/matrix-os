// @vitest-environment jsdom
// Spec 2797 → Catalog → Chat (chat.header, chat.tool, chat.thinking,
// chat.approval, chat.ask, chat.artifact, chat.list) and nav.rail, the blocks
// of the default Chats view ("Today's Matrix" → Chats app), and Protected
// core: chat.approval only reflects a pending approval and routes the press
// through the host prompt. Faults caught: a block that draws approve or merge
// buttons that look like the host's trust prompt, agent text rendered as
// markup, a status shown in a hard-coded word, a list that loses the open chat
// or emits the wrong id, a step whose output cannot be opened by keyboard.
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViewNode } from "@matrix-os/contracts/blackboard";
import { BlockThemeProvider, BlockView, BUILT_IN_BLOCKS } from "../../../packages/blocks/src/index";

afterEach(cleanup);

function show(node: ViewNode, data: Record<string, unknown> = {}, width = 720) {
  const definition = BUILT_IN_BLOCKS.find((block) => block.manifest.type === node.type)!;
  const onEvent = vi.fn();
  const result = render(
    <BlockThemeProvider theme={{ preset: "night", status: { words: { working: "busy", "needs-you": "waiting on you" } } }}>
      <BlockView definition={definition} node={node} data={data} status="ready" width={width} onEvent={onEvent} />
    </BlockThemeProvider>,
  );
  return { ...result, onEvent };
}

describe("chat.header", () => {
  const chat = { title: "Import recipes from a link", agent: "Builder", branch: "feat-import", project: "Recipe box" };

  it("names the chat with its agent, branch and project", () => {
    show({ id: "n_head", type: "chat.header" }, { chat });
    expect(screen.getByRole("heading", { name: "Import recipes from a link" })).toBeTruthy();
    expect(screen.getByText("Builder · feat-import · Recipe box")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("offers link and more only through the view's actions", () => {
    const { onEvent } = show({ id: "n_head", type: "chat.header", actions: { link: { op: "toast" }, more: { op: "view.open" } } }, { chat });
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(onEvent.mock.calls).toEqual([["link", {}], ["more", {}]]);
  });
});

describe("chat.tool", () => {
  const steps = [
    { id: "edit", kind: "edit", title: "Edited 3 files", meta: "+84 −12", status: "done" },
    { id: "test", kind: "test", title: "Ran tests", meta: "all passing", status: "done" },
    { id: "cmd", kind: "command", title: "pnpm test parse-recipe", output: "✓ reads title\n<b>3 passed</b>", status: "done" },
  ];

  it("lists the steps in order with their result", () => {
    show({ id: "n_tool", type: "chat.tool" }, { steps });
    const items = screen.getAllByRole("listitem");
    expect(items.map((item, index) => item.textContent?.includes(steps[index]!.title))).toEqual([true, true, true]);
    expect(within(items[0]!).getByText("+84 −12")).toBeTruthy();
  });

  it("opens a step's output with a real button and keeps it as text", () => {
    const { container } = show({ id: "n_tool", type: "chat.tool" }, { steps });
    const toggle = screen.getByRole("button", { name: /pnpm test parse-recipe/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector("pre")?.textContent).toContain("<b>3 passed</b>");
    expect(container.querySelector("b")).toBeNull();
  });

  it("emits stepSelect for a step without output only when the view asks", () => {
    show({ id: "n_tool", type: "chat.tool" }, { steps });
    expect(screen.queryByRole("button", { name: /Edited 3 files/ })).toBeNull();
    cleanup();
    const { onEvent } = show({ id: "n_tool", type: "chat.tool", actions: { stepSelect: { op: "view.open" } } }, { steps });
    fireEvent.click(screen.getByRole("button", { name: /Edited 3 files/ }));
    expect(onEvent).toHaveBeenCalledWith("stepSelect", { id: "edit" });
  });
});

describe("chat.thinking", () => {
  it("announces what the agent is doing politely", () => {
    show({ id: "n_think", type: "chat.thinking" }, { text: "Reading 14 recipes to learn your units" });
    const status = screen.getByRole("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.textContent).toContain("Reading 14 recipes to learn your units");
  });
});

describe("chat.approval", () => {
  const approval = { id: "apr_1", agent: "Reviewer", title: "Merge feat-import into main?", summary: "3 files · tests passing · no conflicts", status: "needs-you" };

  it("shows the pending approval with the owner's status word and no answer buttons", () => {
    show({ id: "n_apr", type: "chat.approval", actions: { review: { op: "view.open", input: { approval: "{{ id }}" } } } }, { approval });
    const card = screen.getByRole("article", { name: "Merge feat-import into main?" });
    expect(within(card).getByText("waiting on you")).toBeTruthy();
    expect(within(card).getByText("Reviewer")).toBeTruthy();
    expect(within(card).getAllByRole("button").map((button) => button.textContent)).toEqual(["Review"]);
  });

  it("routes the press to the host prompt by id", () => {
    const { onEvent } = show({ id: "n_apr", type: "chat.approval", actions: { review: { op: "view.open", input: { approval: "{{ id }}" } } } }, { approval });
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(onEvent).toHaveBeenCalledWith("review", { id: "apr_1" });
  });

  it("draws no button at all without the view's review action", () => {
    show({ id: "n_apr", type: "chat.approval" }, { approval });
    expect(screen.queryAllByRole("button")).toEqual([]);
  });
});

describe("chat.ask", () => {
  const ask = { id: "ask_1", question: "Where should new recipes go?", options: [{ id: "top", label: "Top of the list", recommended: true }, { id: "folder", label: "Into a \"new\" folder" }, { id: "each", label: "Ask me each time" }] };

  it("asks with real radio choices and marks the recommended one", () => {
    show({ id: "n_ask", type: "chat.ask" }, { ask });
    const group = screen.getByRole("radiogroup", { name: "Where should new recipes go?" });
    expect(within(group).getAllByRole("radio").map((radio) => radio.getAttribute("value"))).toEqual(["top", "folder", "each"]);
    expect(within(group).getByText("recommended")).toBeTruthy();
  });

  it("emits the chosen option with the question's id", () => {
    const { onEvent } = show({ id: "n_ask", type: "chat.ask" }, { ask });
    fireEvent.click(screen.getByRole("radio", { name: "Ask me each time" }));
    expect(onEvent).toHaveBeenCalledWith("answer", { id: "ask_1", option: "each" });
    expect((screen.getByRole("radio", { name: "Ask me each time" }) as HTMLInputElement).checked).toBe(true);
  });
});

describe("chat.artifact", () => {
  const artifact = { id: "art_1", kind: "app", slug: "money", name: "Money", summary: "6 blocks · reads your expenses" };

  it("names what was made and offers only the actions the view wires", () => {
    const { onEvent } = show({ id: "n_art", type: "chat.artifact", actions: { open: { op: "apps.open", input: { slug: "{{ slug }}" } }, pin: { op: "view.open" } } }, { artifact });
    const card = screen.getByRole("article", { name: "Money" });
    expect(within(card).getByText("app · 6 blocks · reads your expenses")).toBeTruthy();
    expect(within(card).getAllByRole("button").map((button) => button.textContent)).toEqual(["Open", "Put on home"]);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    fireEvent.click(screen.getByRole("button", { name: "Put on home" }));
    expect(onEvent.mock.calls).toEqual([["open", { id: "art_1", slug: "money" }], ["pin", { id: "art_1", slug: "money" }]]);
  });
});

describe("chat.list", () => {
  const chats = [
    { id: "c1", title: "Import recipes from a link", preview: "Builder: done in feat-import", at: "2026-12-16T09:58:00Z", pinned: true, unread: true },
    { id: "c2", title: "Weekly review", preview: "You: what slipped last week?", at: "2026-12-16T09:00:00Z", pinned: true },
    { id: "c3", title: "Trip to Lisbon", preview: "Researcher: 3 flights under €120", at: "2026-12-14T10:00:00Z" },
  ];

  it("lists chats as buttons, marks the open one and emits the chosen id", () => {
    const { onEvent } = show({ id: "n_chats", type: "chat.list" }, { chats, current: "c2" });
    const buttons = within(screen.getByRole("list")).getAllByRole("button");
    expect(buttons.map((button) => button.getAttribute("aria-current"))).toEqual([null, "page", null]);
    expect(buttons[0]!.textContent).toContain("Builder: done in feat-import");
    expect(within(buttons[0]!).getByLabelText("Unread")).toBeTruthy();
    expect(within(buttons[0]!).getByLabelText("Pinned")).toBeTruthy();
    fireEvent.click(buttons[2]!);
    expect(onEvent).toHaveBeenCalledWith("chatSelect", { id: "c3" });
  });
});

describe("nav.rail", () => {
  const sections = [
    { id: "agents", title: "agents", items: [{ id: "builder", label: "Builder", status: "working" }, { id: "reviewer", label: "Reviewer", status: "needs-you" }] },
    { id: "worktrees", title: "worktrees", items: [{ id: "feat-import", label: "feat-import", meta: "+84", mono: true }] },
    { id: "pinned", title: "pinned", items: [{ id: "c1", label: "Weekly review" }] },
  ];

  it("draws each section under its heading with statuses in the owner's words", () => {
    show({ id: "n_rail", type: "nav.rail" }, { sections, current: "builder" });
    const nav = screen.getByRole("navigation", { name: "Navigation" });
    expect(within(nav).getAllByRole("heading").map((heading) => heading.textContent)).toEqual(["agents", "worktrees", "pinned"]);
    expect(within(nav).getByText("busy")).toBeTruthy();
    expect(within(nav).getByText("waiting on you")).toBeTruthy();
    expect(within(nav).getByText("+84")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Builder/ }).getAttribute("aria-current")).toBe("page");
  });

  it("emits the section and item that were chosen", () => {
    const { onEvent } = show({ id: "n_rail", type: "nav.rail" }, { sections });
    fireEvent.click(screen.getByRole("button", { name: /feat-import/ }));
    expect(onEvent).toHaveBeenCalledWith("select", { section: "worktrees", id: "feat-import" });
  });
});
