// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ChatBusyIndicator } from "../../shell/src/components/chat/ChatBusyIndicator";
afterEach(() => { cleanup(); vi.useRealTimers(); });

// Fault: a run that has not reported a tool yet shows bare dots instead of Figma 3b.3's "Working for 2s".
it("says how long the agent has been working, without announcing every tick", () => {
  vi.useFakeTimers();
  render(<ChatBusyIndicator />);
  const status = screen.getByRole("status", { name: "Agent is working" });
  expect(status.textContent).toContain("Working for 0s");
  act(() => { vi.advanceTimersByTime(2_000); });
  expect(status.textContent).toContain("Working for 2s");
  expect(status.querySelector(".st-work-header")).toBeTruthy();
});
