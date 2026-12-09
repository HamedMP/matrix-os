// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ToolCallGroup } from "../../shell/src/components/ToolCallGroup";
import type { ChatMessage } from "../../shell/src/lib/chat";
afterEach(cleanup);

const tool = (id: string, kind: string, label: string, state: "running" | "completed" | "failed", preview?: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id, role: "system", content: `${state === "running" ? "Using" : "Used"} ${label}`, timestamp: 1_000_000, tool: label,
  toolDisplay: { id, kind, state, label, ...(preview ? { preview, previewKind: kind === "command" ? "command" : "path" } : {}) },
  ...extra,
});

it("shows the full command and result when a finished canonical tool expands", () => {
  render(<ToolCallGroup tools={[{ id: "tool_test", role: "system", content: "Used Run command", timestamp: 0, tool: "Run command", toolDisplay: { id: "tool_test", kind: "command", state: "failed", label: "Run command", preview: "bun run test", previewKind: "command", detail: "Working directory: projects/demo\n\n1 test failed" } }]} />);
  // Finished work starts collapsed (Figma 4.2); the header opens the step list.
  expect(screen.queryByText("bun run test")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Worked/ }));
  expect(screen.getByText("bun run test")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /Ran/ }));
  expect(screen.getByText(/1 test failed/)).toBeTruthy();
  expect(screen.getAllByLabelText("Failed").length).toBeGreaterThan(0);
});

it("lists running steps open under a Working header with Figma verbs and a step count (3b.3)", () => {
  render(<ToolCallGroup tools={[
    tool("a", "dynamic_tool", "Read", "completed", "packages/gateway/src/terminal/reconnect.ts"),
    tool("b", "command", "Run command", "running", "bun run test -- terminal/reconnect"),
  ]} />);
  const header = screen.getByRole("button", { name: /Working/ });
  expect(header.getAttribute("aria-expanded")).toBe("true");
  expect(header.textContent).toContain("· 2 steps");
  expect(screen.getByText("Read")).toBeTruthy();
  expect(screen.getByText("Ran")).toBeTruthy();
  expect(screen.getByText("packages/gateway/src/terminal/reconnect.ts")).toBeTruthy();
  expect(screen.getByLabelText("Running")).toBeTruthy();
});

it("treats the live tail of an active run as working even between tool calls", () => {
  render(<ToolCallGroup tools={[
    tool("a", "dynamic_tool", "Find files", "completed", "**/*reconnect*", { metadata: { runActive: true } }),
    tool("b", "dynamic_tool", "Search files", "failed", "reconnect"),
  ]} />);
  expect(screen.getByRole("button", { name: /^Working for / }).getAttribute("aria-expanded")).toBe("true");
  expect(screen.getAllByText("Searched")).toHaveLength(2);
});

it("says how long finished work took when the run end is known", () => {
  render(<ToolCallGroup tools={[
    tool("a", "file_change", "Update file", "completed", "src/a.ts", { metadata: { runCompletedAt: 1_000_000 + 72_000 } }),
  ]} />);
  expect(screen.getByRole("button", { name: /Worked for 1m 12s/ })).toBeTruthy();
});

it("shows the image generation glare while the canonical activity is running", () => {
  render(<ToolCallGroup tools={[{
    id: "tool_image", role: "system", content: "Using Generating image", timestamp: 0,
    tool: "Generating image",
    toolDisplay: { id: "tool_image", kind: "image_generation", state: "running", label: "Generating image" },
  }]} />);
  expect(screen.getByRole("status", { name: "Generating image" }).className).toContain("image-generation-glare");
});
