// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CanonicalChatQueuedTurn } from "@matrix-os/contracts";
import { ChatSteerQueueSwitch, QueuedTurnsPanel, isSteerShortcut } from "@matrix-os/ui";
import { ChatSteerQueueSwitch as Direct } from "../../../packages/ui/src/chat/composer/ChatSteerQueueSwitch";

afterEach(cleanup);

// Fault: 5.12 (3067:21821) has no way to choose whether a follow-up steers the run now or waits for the turn.
it("offers Steer now and Queue as one choice with the caption, and reports the pick", () => {
  const onModeChange = vi.fn();
  render(<ChatSteerQueueSwitch mode="steer" onModeChange={onModeChange} steerAvailable />);
  const group = screen.getByRole("radiogroup", { name: "When to send a follow-up" });
  const [steer, queue] = screen.getAllByRole("radio");
  expect(steer?.getAttribute("aria-checked")).toBe("true");
  expect(steer?.textContent).toMatch(/^Steer now/);
  expect(queue?.textContent).toMatch(/^Queue/);
  expect(group.parentElement?.textContent).toContain("Steer: next tool step · Queue: after turn.");
  fireEvent.click(queue!);
  expect(onModeChange).toHaveBeenCalledWith("queue");
  expect(Direct).toBe(ChatSteerQueueSwitch);
});

it("moves between the two choices with the arrow keys", () => {
  const onModeChange = vi.fn();
  render(<ChatSteerQueueSwitch mode="steer" onModeChange={onModeChange} steerAvailable />);
  const [steer, queue] = screen.getAllByRole("radio");
  expect(steer?.tabIndex).toBe(0);
  expect(queue?.tabIndex).toBe(-1);
  fireEvent.keyDown(steer!, { key: "ArrowRight" });
  expect(onModeChange).toHaveBeenCalledWith("queue");
});

// Fault: a run that can't take same-run steering still offers Steer now, or hides why.
it("disables Steer now with the reason when the run can't be steered", () => {
  const onModeChange = vi.fn();
  render(<ChatSteerQueueSwitch mode="queue" onModeChange={onModeChange} steerAvailable={false} steerUnavailableReason="OpenCode can't take steering mid-run." />);
  const [steer] = screen.getAllByRole("radio");
  expect((steer as HTMLButtonElement).disabled).toBe(true);
  expect(steer?.getAttribute("title")).toBe("OpenCode can't take steering mid-run.");
  expect(screen.getByRole("radiogroup").parentElement?.textContent).toContain("OpenCode can't take steering mid-run.");
  fireEvent.click(steer!);
  expect(onModeChange).not.toHaveBeenCalled();
});

const turn = (id: string, text: string, position: number) => ({
  id, chatId: "chat_1", clientRequestId: `req_${id}`, position, parts: [{ type: "text", text }], createdAt: "2026-12-10T01:00:00.000Z",
}) as unknown as CanonicalChatQueuedTurn;

// Fault: the queued list lacks 5.12's "Queued after this turn N" heading and per-row "Steer now".
it("heads the queue with its count and labels each row's Steer now", () => {
  const onSteer = vi.fn();
  render(<QueuedTurnsPanel turns={[turn("q1", "Also update the docs page for reconnect", 1), turn("q2", "Then run the e2e shell suite", 2)]}
    canSteer onSteer={onSteer} onCancel={vi.fn()} />);
  const queue = screen.getByRole("region", { name: "Queued turns" });
  expect(queue.querySelector(".st-queue-head")?.textContent).toBe("Queued after this turn2");
  const steer = screen.getByRole("button", { name: "Steer Also update the docs page for reconnect" });
  expect(steer.textContent).toBe("Steer now");
  fireEvent.click(steer);
  expect(onSteer).toHaveBeenCalledWith("q1");
  expect(screen.getByRole("button", { name: "Cancel Then run the e2e shell suite" })).toBeTruthy();
});

// Fault: one host steered on the other platform's modifier, or a chord with Shift/Alt still steered.
it("reads Steer now as ⌘↵ on macOS and Ctrl+↵ elsewhere, with no other modifier (shared by Web and Electron)", () => {
  const key = (mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>>) => ({
    key: "Enter", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods,
  });
  expect(isSteerShortcut(key({ metaKey: true }), true)).toBe(true);
  expect(isSteerShortcut(key({ ctrlKey: true }), true)).toBe(false);
  expect(isSteerShortcut(key({ ctrlKey: true }), false)).toBe(true);
  expect(isSteerShortcut(key({ metaKey: true }), false)).toBe(false);
  expect(isSteerShortcut(key({ ctrlKey: true, shiftKey: true }), false)).toBe(false);
  expect(isSteerShortcut(key({}), false)).toBe(false);
});

// Figma 5.12 (integration lead + orchestrator): one hint row under the composer, reading exactly
// "Steer now ⌘↵ | Queue ↵ · Steer: next tool step · Queue: after turn." with the platform's keys from formatShortcut.
describe("the Steer/Queue hint row copy", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const row = () => screen.getByRole("radiogroup", { name: "When to send a follow-up" }).parentElement!.textContent;

  // Fault: the row's copy drifted from Figma 5.12, or showed macOS keys on another platform.
  it("reads the Figma string with macOS keys on macOS", () => {
    vi.stubGlobal("navigator", { ...navigator, platform: "MacIntel", userAgentData: undefined });
    render(<ChatSteerQueueSwitch mode="queue" onModeChange={vi.fn()} steerAvailable />);
    expect(row()).toBe("Steer now ⌘↵ | Queue ↵ · Steer: next tool step · Queue: after turn.");
  });

  it("reads the same string with Ctrl keys elsewhere", () => {
    vi.stubGlobal("navigator", { ...navigator, platform: "Linux x86_64", userAgentData: undefined });
    render(<ChatSteerQueueSwitch mode="queue" onModeChange={vi.fn()} steerAvailable />);
    expect(row()).toBe("Steer now Ctrl+Enter | Queue Enter · Steer: next tool step · Queue: after turn.");
  });

  it("keeps the disabled-steer reason in the same row", () => {
    vi.stubGlobal("navigator", { ...navigator, platform: "MacIntel", userAgentData: undefined });
    render(<ChatSteerQueueSwitch mode="queue" onModeChange={vi.fn()} steerAvailable={false} />);
    expect(row()).toBe("Steer now ⌘↵ | Queue ↵ · This run can't be steered. Queue: after turn.");
  });
});
