// @vitest-environment jsdom
import React from "react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { MatrixAgentOverlay, MatrixAgentPanel } from "../../../packages/ui/src/matrix-agent/MatrixAgentOverlay";
import { useMatrixAgentShortcut } from "../../../packages/ui/src/matrix-agent/use-matrix-agent-shortcut";
import { createMatrixAgentStore, MatrixAgentStoreProvider, type MatrixAgentStore } from "../../../packages/ui/src/matrix-agent/matrix-agent-store";
import { formatContextPreamble } from "../../../packages/ui/src/matrix-agent/context";
import type { MatrixAgentChatPort } from "../../../packages/ui/src/matrix-agent/chat-port";

const CONTEXT = [
  { kind: "project" as const, id: "matrix-os", label: "matrix-os" },
  { kind: "tab" as const, id: "fix-ci", label: "fix-ci · claude" },
  { kind: "computer" as const, id: "main", label: "Main computer" },
];

let store: MatrixAgentStore;
let port: MatrixAgentChatPort & { submit: ReturnType<typeof vi.fn>; openChatTab: ReturnType<typeof vi.fn> };
beforeEach(() => {
  store = createMatrixAgentStore();
  port = { submit: vi.fn(async () => true), openChatTab: vi.fn(() => true) };
});
afterEach(cleanup);

function Shortcut() { useMatrixAgentShortcut(); return null; }

function mount(children: React.ReactNode = <MatrixAgentOverlay port={port} zIndex={665} greetingName="Hamed" />) {
  return render(<MatrixAgentStoreProvider store={store}><button type="button">opener</button><Shortcut />{children}</MatrixAgentStoreProvider>);
}

describe("MatrixAgentOverlay", () => {
  it("hosts the setup action once in the open rabbit, preserving its handler and chat draft when docked", () => {
    const resume = vi.fn();
    const onboardingContent = <button type="button" onClick={resume}>Resume setup</button>;
    mount(<><MatrixAgentOverlay port={port} zIndex={665} onboardingContent={onboardingContent} />
      <MatrixAgentPanel port={port} onboardingContent={onboardingContent} /></>);
    expect(screen.queryByRole("button", { name: "Resume setup" })).toBeNull();
    act(() => store.open());
    fireEvent.change(screen.getByRole("textbox", { name: "Message Matrix" }), { target: { value: "my draft" } });
    const action = () => screen.getByRole("button", { name: "Resume setup" });
    expect(screen.getByRole("dialog")).toContainElement(action());
    fireEvent.click(action());
    act(() => store.setSurface("panel"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("region", { name: "Matrix" })).toContainElement(action());
    fireEvent.click(action());
    expect(resume).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("textbox", { name: "Message Matrix" })).toHaveValue("my draft");
    act(() => store.close());
    expect(screen.queryByRole("button", { name: "Resume setup" })).toBeNull();
  });

  it("renders nothing until opened, then the greeting, chips, quick starts and model line", () => {
    mount();
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => store.open({ context: CONTEXT }));
    const dialog = screen.getByRole("dialog", { name: "Matrix" });
    // Chat text never enters session replay.
    expect(dialog).toHaveClass("ph-no-capture");
    expect(dialog).toHaveStyle({ zIndex: "665" });
    expect(screen.getByRole("heading", { name: "Hey Hamed" })).toBeInTheDocument();
    for (const chip of CONTEXT) expect(screen.getByRole("button", { name: `Remove ${chip.label} from this message` })).toBeInTheDocument();
    for (const label of ["Research anything", "Plan my week", "Build a website", "Work on my code"]) expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    expect(screen.getByText("Matrix AI")).toBeInTheDocument();
  });

  it("light-dismisses on a press outside, keeping the draft, but not from its own trigger", () => {
    mount();
    act(() => store.open());
    fireEvent.change(screen.getByRole("textbox", { name: "Message Matrix" }), { target: { value: "half a thought" } });
    const trigger = document.createElement("button");
    trigger.setAttribute("data-matrix-agent-trigger", "");
    document.body.appendChild(trigger);
    try {
      fireEvent.pointerDown(trigger);
      expect(store.getSnapshot().open).toBe(true);
      fireEvent.pointerDown(screen.getByRole("textbox", { name: "Message Matrix" }));
      expect(store.getSnapshot().open).toBe(true);
      fireEvent.pointerDown(screen.getByRole("button", { name: "opener" }));
      expect(store.getSnapshot()).toMatchObject({ open: false, draft: "half a thought" });
    } finally { trigger.remove(); }
  });

  it("adds a quick start below an unsent draft instead of replacing it", () => {
    mount(<MatrixAgentOverlay port={{ ...port, submit: undefined }} zIndex={665} greetingName="Hamed" />);
    act(() => store.open());
    fireEvent.change(screen.getByRole("textbox", { name: "Message Matrix" }), { target: { value: "my half-written thought" } });
    fireEvent.click(screen.getByRole("button", { name: /Plan my week/ }));
    expect(store.getSnapshot().draft).toMatch(/^my half-written thought\n\n/);
  });

  it("says why there is no mic when the computer needs an update, and typing still works", () => {
    mount(<MatrixAgentOverlay port={port} zIndex={665} greetingName="Hamed" talkNotice="Update your computer to use talk." />);
    act(() => store.open());
    expect(screen.getByText("Update your computer to use talk.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Talk to Matrix" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Message Matrix" })).toBeEnabled();
  });

  it("leaves a removed chip out of the next turn only", async () => {
    mount();
    act(() => store.open({ context: CONTEXT }));
    fireEvent.click(screen.getByRole("button", { name: "Remove fix-ci · claude from this message" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Message Matrix" }), { target: { value: "why did CI fail?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(port.submit).toHaveBeenCalledTimes(1));
    expect(port.submit.mock.calls[0]![0]).toEqual({ text: "why did CI fail?", context: [CONTEXT[0], CONTEXT[2]] });
    // The draft clears after the server accepts it, and the chip is back for the next message.
    await waitFor(() => expect(store.getSnapshot().draft).toBe(""));
    expect(screen.getByRole("button", { name: "Remove fix-ci · claude from this message" })).toBeInTheDocument();
  });

  it("brings removed chips back after a send even when the owner kept typing", async () => {
    let resolve: (value: boolean) => void = () => undefined;
    port.submit.mockImplementationOnce(() => new Promise<boolean>((done) => { resolve = done; }));
    mount();
    act(() => store.open({ context: CONTEXT }));
    fireEvent.click(screen.getByRole("button", { name: "Remove fix-ci · claude from this message" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Message Matrix" }), { target: { value: "first" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Message Matrix" }), { target: { value: "second, typed while sending" } });
    await act(async () => { resolve(true); });
    expect(store.getSnapshot()).toMatchObject({ draft: "second, typed while sending", dismissedContext: [] });
  });

  it("never sends the same turn twice after closing and reopening mid-send", async () => {
    let resolve: (value: boolean) => void = () => undefined;
    port.submit.mockImplementationOnce(() => new Promise<boolean>((done) => { resolve = done; }));
    mount();
    act(() => store.open());
    fireEvent.change(screen.getByRole("textbox", { name: "Message Matrix" }), { target: { value: "plan my week" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    act(() => store.close());
    act(() => store.open());
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message Matrix" }), { key: "Enter" });
    expect(port.submit).toHaveBeenCalledTimes(1);
    await act(async () => { resolve(true); });
  });

  it("keeps the draft when the send fails", async () => {
    port.submit.mockResolvedValueOnce(false);
    mount();
    act(() => store.open());
    fireEvent.change(screen.getByRole("textbox", { name: "Message Matrix" }), { target: { value: "plan my week" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message Matrix" }), { key: "Enter" });
    await waitFor(() => expect(port.submit).toHaveBeenCalled());
    expect(store.getSnapshot().draft).toBe("plan my week");
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't send. Your message is still here.");
  });

  it("fills the composer from a quick start", () => {
    mount();
    act(() => store.open());
    fireEvent.click(screen.getByRole("button", { name: "Plan my week" }));
    expect(screen.getByRole("textbox", { name: "Message Matrix" })).toHaveValue("Plan my week");
    expect(screen.getByRole("textbox", { name: "Message Matrix" })).toHaveFocus();
  });

  it("opens as a chat tab with the draft and its context", () => {
    mount();
    act(() => store.open({ context: CONTEXT }));
    fireEvent.change(screen.getByRole("textbox", { name: "Message Matrix" }), { target: { value: "half-written thought" } });
    fireEvent.click(screen.getByRole("button", { name: "Open as chat tab" }));
    expect(port.openChatTab).toHaveBeenCalledWith({ draft: "half-written thought", context: CONTEXT });
    expect(store.getSnapshot().open).toBe(false);
  });

  it("closes on Escape and returns focus to the opener", () => {
    mount();
    const opener = screen.getByRole("button", { name: "opener" });
    opener.focus();
    act(() => store.open());
    expect(screen.getByRole("textbox", { name: "Message Matrix" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(store.getSnapshot().open).toBe(false);
    expect(opener).toHaveFocus();
  });

  it("closes on an unhandled Escape from a shell-owned portal and restores focus", () => {
    let consume: "stop" | "prevent" | null = "stop";
    function Shell() {
      const [outlet, setOutlet] = React.useState<HTMLDivElement | null>(null);
      return <>
        <MatrixAgentOverlay port={port} zIndex={665} onboardingContent={<div ref={setOutlet} />} />
        {outlet && createPortal(<input aria-label="Search apps" onKeyDown={(event) => {
          if (consume === "stop") event.stopPropagation();
          if (consume === "prevent") event.preventDefault();
        }} />, outlet)}
      </>;
    }
    mount(<Shell />);
    const opener = screen.getByRole("button", { name: "opener" });
    opener.focus();
    act(() => store.open());
    const search = screen.getByRole("textbox", { name: "Search apps" });
    search.focus();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(store.getSnapshot().open).toBe(true);
    consume = "prevent";
    fireEvent.keyDown(search, { key: "Escape" });
    expect(store.getSnapshot().open).toBe(true);
    consume = null;
    fireEvent.keyDown(search, { key: "Escape" });
    expect(store.getSnapshot().open).toBe(false);
    expect(opener).toHaveFocus();
  });

  it("lets a nested React control consume Escape inside the ordinary chat body", () => {
    mount(<MatrixAgentOverlay port={port} zIndex={665}
      onboardingContent={<input aria-label="Nested search" onKeyDown={(event) => event.preventDefault()} />} />);
    act(() => store.open());
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Nested search" }), { key: "Escape" });
    expect(store.getSnapshot().open).toBe(true);
  });

  it("toggles with ⌘J (and Ctrl+J off Mac), and ignores it while a terminal has focus", () => {
    mount();
    fireEvent.keyDown(window, { key: "j", metaKey: true });
    expect(store.getSnapshot().open).toBe(true);
    fireEvent.keyDown(window, { key: "j", ctrlKey: true });
    expect(store.getSnapshot().open).toBe(false);
    const xterm = document.createElement("textarea");
    xterm.className = "xterm-helper-textarea";
    document.body.appendChild(xterm);
    xterm.focus();
    fireEvent.keyDown(xterm, { key: "j", ctrlKey: true });
    expect(store.getSnapshot().open).toBe(false);
    xterm.remove();
  });

  it("shares one draft between the overlay and the side panel", () => {
    mount(<><MatrixAgentOverlay port={port} zIndex={665} /><MatrixAgentPanel port={port} /></>);
    act(() => store.open({ surface: "panel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Message Matrix" }), { target: { value: "one draft" } });
    act(() => store.setSurface("overlay"));
    expect(screen.getByRole("textbox", { name: "Message Matrix" })).toHaveValue("one draft");
  });
});

describe("formatContextPreamble", () => {
  it("names each chip once, and nothing for no context", () => {
    expect(formatContextPreamble([])).toBe("");
    expect(formatContextPreamble(CONTEXT)).toBe("Context: project matrix-os · tab fix-ci · claude · computer Main computer");
  });
});
