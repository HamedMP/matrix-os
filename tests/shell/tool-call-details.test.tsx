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

it("shows the latest running step and lets readers drill into earlier steps", () => {
  render(<ToolCallGroup tools={[
    tool("a", "dynamic_tool", "Read", "completed", "packages/gateway/src/terminal/reconnect.ts"),
    tool("b", "command", "Run command", "running", "bun run test -- terminal/reconnect"),
  ]} />);
  const header = screen.getByRole("button", { name: /Working/ });
  expect(header.getAttribute("aria-expanded")).toBe("true");
  expect(header.textContent).toContain("· 2 steps");
  expect(screen.getByText("Ran")).toBeTruthy();
  expect(screen.getByLabelText("Running")).toBeTruthy();
  const earlier = screen.getByRole("button", { name: "1 previous activity" });
  expect(earlier.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("packages/gateway/src/terminal/reconnect.ts")).toBeNull();
  fireEvent.click(earlier);
  expect(earlier.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("Read")).toBeTruthy();
  expect(screen.getByText("packages/gateway/src/terminal/reconnect.ts")).toBeTruthy();
  expect(screen.getByLabelText("Running")).toBeTruthy();
  fireEvent.click(earlier);
  expect(screen.queryByText("packages/gateway/src/terminal/reconnect.ts")).toBeNull();
});

it("treats the live tail of an active run as working even between tool calls", () => {
  render(<ToolCallGroup tools={[
    tool("a", "dynamic_tool", "Find files", "completed", "**/*reconnect*", { metadata: { runActive: true } }),
    tool("b", "dynamic_tool", "Search files", "failed", "reconnect"),
  ]} />);
  expect(screen.getByRole("button", { name: /^Working for / }).getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "1 previous activity" }));
  expect(screen.getAllByText("Searched")).toHaveLength(2);
});

// Figma 3b.3: each tool row shows how long it took ("0.1s", "12s") once it settled.
it("shows each settled step's duration on its row", () => {
  const { container } = render(<ToolCallGroup tools={[
    tool("a", "dynamic_tool", "Read", "completed", "src/a.ts", { metadata: { runActive: true }, toolDisplay: { id: "a", kind: "dynamic_tool", state: "completed", label: "Read", preview: "src/a.ts", startedAt: "2026-12-09T18:00:00.000Z", endedAt: "2026-12-09T18:00:00.100Z" } }),
    tool("b", "command", "Run command", "completed", "bun test", { toolDisplay: { id: "b", kind: "command", state: "completed", label: "Run command", preview: "bun test", startedAt: "2026-12-09T18:00:01.000Z", endedAt: "2026-12-09T18:00:13.000Z" } }),
    tool("c", "command", "Run command", "running", "bun test --repeat 20", { toolDisplay: { id: "c", kind: "command", state: "running", label: "Run command", preview: "bun test --repeat 20", startedAt: "2026-12-09T18:00:14.000Z" } }),
  ]} />);
  fireEvent.click(screen.getByRole("button", { name: "2 previous activities" }));
  expect([...container.querySelectorAll(".st-work-row")].map((row) => row.querySelector(".st-work-meta")?.textContent ?? null)).toEqual(["0.1s", "12s", null]);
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
