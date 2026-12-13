// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CanonicalChatQueuedTurn } from "@matrix-os/contracts";
import { ChatComposerOptionControls, ChatNewChatContent, ChatProjectContextPicker, ChatPromptInput, QueuedTurnsPanel } from "../../packages/ui/src/index.js";

afterEach(cleanup);

const turn: CanonicalChatQueuedTurn = {
  id: "cqturn_parts", chatId: "chat_parts", clientRequestId: "req_parts", position: 1,
  parts: [{ type: "text", text: "Check the logs" }], selection: { instanceId: "pi_default", model: "anthropic:claude-sonnet-5" },
  interactionMode: "default", permissionMode: "supervised", createdAt: "2026-09-10T00:00:00.000Z", updatedAt: "2026-09-10T00:00:00.000Z",
};

describe("shared Chat composer parts", () => {
  it("queues a draft while busy when the host allows it, otherwise shows Stop", () => {
    const onAbort = vi.fn();
    const onSubmit = vi.fn();
    const view = render(<ChatPromptInput value="next" onChange={() => {}} onSubmit={onSubmit} onAbort={onAbort} busy submitWhileBusy sendLabel="Queue next" />);
    fireEvent.click(screen.getByRole("button", { name: "Queue next" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();

    view.rerender(<ChatPromptInput value="next" onChange={() => {}} onSubmit={onSubmit} onAbort={onAbort} busy />);
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(onAbort).toHaveBeenCalledTimes(1);
  });

  it("omits drag reorder and Edit when the host has no handlers", () => {
    const onSteer = vi.fn();
    const onCancel = vi.fn();
    render(<QueuedTurnsPanel turns={[turn]} canSteer onSteer={onSteer} onCancel={onCancel} />);

    expect(screen.queryByRole("button", { name: "Reorder Check the logs" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Steer Check the logs" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel Check the logs" }));
    expect(onSteer).toHaveBeenCalledWith("cqturn_parts");
    expect(onCancel).toHaveBeenCalledWith("cqturn_parts");
    // Figma 5.12: no ⋯ menu; Edit is a direct button only for hosts with an edit flow.
    expect(screen.queryByRole("button", { name: /More actions/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit queued message" })).toBeNull();
  });

  it("hides an automatic Slack input while retaining its position during manual queue edits", () => {
    const onReorder = vi.fn();
    const automatic = { ...turn, id: "cqturn_automatic", position: 2, clientRequestId: `req_slack_summary_${"a".repeat(40)}`,
      parts: [{ type: "text" as const, text: "Summarize this Slack update" }],
    };
    const sameTextTypedByUser = { ...automatic, id: "cqturn_manual", position: 3, clientRequestId: "req_manual" };
    render(<QueuedTurnsPanel turns={[turn, automatic, sameTextTypedByUser]} onSteer={vi.fn()} onCancel={vi.fn()} onReorder={onReorder} />);

    expect(screen.getAllByText("Summarize this Slack update")).toHaveLength(1);
    fireEvent.keyDown(screen.getByRole("button", { name: "Reorder Summarize this Slack update" }), { key: "ArrowUp" });
    expect(onReorder).toHaveBeenCalledWith([sameTextTypedByUser.id, automatic.id, turn.id], sameTextTypedByUser.id);
  });

  it("hides an automatic Slack input while retaining its position during manual queue edits", () => {
    const onReorder = vi.fn();
    const automatic = { ...turn, id: "cqturn_automatic", position: 2, clientRequestId: `req_slack_summary_${"a".repeat(40)}`,
      parts: [{ type: "text" as const, text: "Summarize this Slack update" }],
    };
    const sameTextTypedByUser = { ...automatic, id: "cqturn_manual", position: 3, clientRequestId: "req_manual" };
    render(<QueuedTurnsPanel turns={[turn, automatic, sameTextTypedByUser]} onSteer={vi.fn()} onCancel={vi.fn()} onReorder={onReorder} />);

    expect(screen.getAllByText("Summarize this Slack update")).toHaveLength(1);
    fireEvent.keyDown(screen.getByRole("button", { name: "Reorder Summarize this Slack update" }), { key: "ArrowUp" });
    expect(onReorder).toHaveBeenCalledWith([sameTextTypedByUser.id, automatic.id, turn.id], sameTextTypedByUser.id);
  });

  it("keeps the reorder handle for hosts that can reorder", () => {
    render(<QueuedTurnsPanel turns={[turn]} onSteer={vi.fn()} onCancel={vi.fn()} onEdit={vi.fn()} onReorder={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Reorder Check the logs" })).toBeInTheDocument();
  });

  it("hides a picker that has one choice and changes a value from its menu", async () => {
    const onChange = vi.fn();
    render(<ChatComposerOptionControls menuSide="top" controls={[
      { id: "effort", label: "Reasoning", value: "low", options: [{ value: "low", label: "Low" }, { value: "high", label: "High" }], onChange },
      { id: "permission-mode", label: "Permission mode", value: "supervised", options: [{ value: "supervised", label: "Supervised" }], onChange: vi.fn() },
    ]} />);

    expect(screen.queryByRole("button", { name: "Permission mode" })).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Reasoning" })[0]!);
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "High" }));
    expect(onChange).toHaveBeenCalledWith("high");
  });

  it("gives toolbar buttons 44px targets on touch screens only", () => {
    const css = readFileSync(path.resolve(import.meta.dirname, "../../packages/ui/src/chat/composer/chat-composer.css"), "utf8");
    render(<div className="matrix-chat-composer">
      <ChatPromptInput value="Ready" onChange={() => {}} onSubmit={() => {}} busy={false} />
    </div>);
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
    try {
      const touch = Array.from(style.sheet!.cssRules).find((rule): rule is CSSMediaRule => (
        rule.type === CSSRule.MEDIA_RULE && (rule as CSSMediaRule).conditionText === "(pointer: coarse)"
      ));
      expect(touch, "Touch sizing must remain scoped to coarse pointers").toBeDefined();
      const send = screen.getByRole("button", { name: "Send" });
      const sizing = Array.from(touch!.cssRules).find((rule): rule is CSSStyleRule => (
        rule.type === CSSRule.STYLE_RULE && send.matches((rule as CSSStyleRule).selectorText)
      ));
      expect(sizing?.style.getPropertyValue("min-width")).toBe("44px");
      expect(sizing?.style.getPropertyValue("min-height")).toBe("44px");
    } finally {
      style.remove();
    }
  });

  it("gives the composer and its menus Electron Desktop's type scale and smoothing", () => {
    const css = readFileSync(path.resolve(import.meta.dirname, "../../packages/ui/src/chat/composer/chat-composer.css"), "utf8");
    const rule = css.match(/\.matrix-chat-composer,\s*\.matrix-chat-composer-menu\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toContain("--text-xs: 11px;");
    expect(rule).toContain("--text-sm: 12px;");
    expect(rule).toContain("--text-base: 13px;");
    expect(rule).toContain("--text-md: 14px;");
    expect(rule).toContain("-webkit-font-smoothing: antialiased;");
  });

  it("marks portaled composer menus so they share the composer's type scale", async () => {
    render(<ChatComposerOptionControls menuSide="top" controls={[
      { id: "effort", label: "Reasoning", value: "low", options: [{ value: "low", label: "Low" }, { value: "high", label: "High" }], onChange: vi.fn() },
    ]} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Reasoning" })[0]!);
    expect(await screen.findByRole("menu", { name: "Reasoning options" })).toHaveClass("matrix-chat-composer-menu");
  });

  it("picks a project for the Chat and removes it again", async () => {
    const onSelect = vi.fn();
    const onRemove = vi.fn();
    const onOpenChange = vi.fn();
    const projects = [
      { id: "proj_second", slug: "second", name: "second", kind: "scratch" as const },
      { id: "proj_first", slug: "first", name: "first", kind: "github" as const, repository: "FinnaAI/first" },
    ];
    const view = render(<ChatProjectContextPicker context={null} compact triggerLabel="Choose project for chat" projects={projects}
      listStatus="ready" onOpenChange={onOpenChange} onSelect={onSelect} onRemove={onRemove} />);

    fireEvent.click(screen.getByRole("button", { name: "Choose project for chat" }));
    expect(onOpenChange).toHaveBeenCalledWith(true);
    const menu = await screen.findByRole("dialog", { name: "Project context picker" });
    expect(menu).toHaveClass("matrix-chat-composer-menu");
    expect(screen.getByRole("option", { name: "second, Scratch" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("option", { name: "first, GitHub, FinnaAI/first" }));
    expect(onSelect).toHaveBeenCalledWith("first");

    view.rerender(<ChatProjectContextPicker context={{ projectId: "first", projectName: "first", projectKind: "github", repositoryLabel: "FinnaAI/first", status: "ready" }}
      projects={projects} listStatus="ready" onSelect={onSelect} onRemove={onRemove} />);
    fireEvent.click(screen.getByRole("button", { name: "Project first" }));
    expect(await screen.findByRole("option", { name: "first, GitHub, FinnaAI/first" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("button", { name: "Remove project context" }));
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it("keeps a long project list scrollable and selects a search result by keyboard", async () => {
    const onSelect = vi.fn();
    const projects = Array.from({ length: 40 }, (_, i) => ({
      slug: `project-${i}`, name: `Project ${i}`,
    }));
    render(<ChatProjectContextPicker context={null} projects={projects}
      listStatus="ready" onSelect={onSelect} onRemove={vi.fn()} />);

    const trigger = screen.getByRole("button", { name: "Add to project" });
    fireEvent.click(trigger);
    const search = await screen.findByRole("searchbox", { name: "Search projects" });
    const dialog = screen.getByRole("dialog", { name: "Project context picker" });
    const list = screen.getByRole("listbox", { name: "Choose project context" });
    expect(dialog.style.maxHeight).toContain("--radix-popover-content-available-height");
    expect(list).toHaveClass("overflow-y-auto");
    expect(list).not.toContainElement(search);
    expect(screen.getAllByRole("option")).toHaveLength(40);

    fireEvent.change(search, { target: { value: "MISSING" } });
    expect(screen.getByText("No matching projects.")).toBeInTheDocument();
    expect(screen.queryByRole("option")).toBeNull();

    fireEvent.change(search, { target: { value: "  pRoJeCt 39 " } });
    const result = screen.getByRole("option", { name: "Project 39, Scratch" });
    expect(screen.getAllByRole("option")).toEqual([result]);
    search.focus();
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(result).toHaveFocus();
    fireEvent.keyDown(result, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("project-39");

    fireEvent.click(trigger);
    expect(await screen.findByRole("searchbox", { name: "Search projects" })).toHaveValue("");
    expect(screen.getAllByRole("option")).toHaveLength(40);
  });

  it("finds and selects a project by its repository name", async () => {
    const onSelect = vi.fn();
    const projects = [
      { slug: "design-kit", name: "Design Kit" },
      { slug: "release-tools", name: "Release Tools", kind: "github" as const, repository: "example/clockwork" },
    ];
    render(<ChatProjectContextPicker context={null} projects={projects}
      listStatus="ready" onSelect={onSelect} onRemove={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Add to project" }));
    const search = await screen.findByRole("searchbox", { name: "Search projects" });
    fireEvent.change(search, { target: { value: "CLOCKWORK" } });
    const result = screen.getByRole("option", { name: "Release Tools, GitHub, example/clockwork" });
    expect(screen.getAllByRole("option")).toEqual([result]);
    fireEvent.click(result);
    expect(onSelect).toHaveBeenCalledWith("release-tools");
  });

  it("explains an empty, failed or disconnected project list", async () => {
    const onRetry = vi.fn();
    const props = { context: null, compact: true, triggerLabel: "Choose project for chat", projects: [], onSelect: vi.fn(), onRemove: vi.fn() };
    const view = render(<ChatProjectContextPicker {...props} listStatus="error" onRetry={onRetry} />);
    fireEvent.click(screen.getByRole("button", { name: "Choose project for chat" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retry projects" }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    view.rerender(<ChatProjectContextPicker {...props} listStatus="ready" />);
    expect(screen.getByText("No projects yet.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create project" })).toBeNull();

    view.rerender(<ChatProjectContextPicker {...props} listStatus="disconnected" />);
    expect(screen.getByText("Project context is unavailable while disconnected.")).toBeInTheDocument();
  });

  it("lets the whole new-Chat screen scroll so a tall composer keeps Send reachable", () => {
    const { container } = render(<ChatNewChatContent logo={null} layout="narrow" onSelect={vi.fn()}
      composer={<button type="button">Send</button>} />);
    const screenRoot = container.querySelector('[data-slot="chat-new-chat-content"]');
    // A clipped root would hide a composer taller than a short phone screen; the menus above the
    // card need the composer column itself to stay unclipped.
    expect(screenRoot).toHaveClass("overflow-y-auto");
    expect(screenRoot).not.toHaveClass("overflow-hidden");
    expect(screen.getByRole("button", { name: "Send" }).parentElement).not.toHaveClass("overflow-y-auto");
  });
});
