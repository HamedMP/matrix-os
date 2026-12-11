// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { SupervisedToolApprovalBar, SupervisedToolApprovalCard } from "../../packages/ui/src/chat/SupervisedToolApprovalCard";
import { ChatApprovalDock, ChatApprovalDockProvider, isApproveShortcut } from "../../packages/ui/src/chat/chat-approval-dock";
import type { ReadChatApprovalDiff } from "@matrix-os/client";
import type { SupervisedToolApproval } from "../../packages/contracts/src/supervised-tool-approval";

// Figma 4.2 Studio/Approval `3064:23226`: the oldest waiting approval docks above the composer, ⌘↵ approves it.
const waiting: Extract<SupervisedToolApproval, { kind: "waiting" }> = {
  kind: "waiting", title: "Run a command · “bun run test -- terminal/reconnect”", summary: "Matrix wants to run a command on your computer.",
  bar: "Run a command", ask: "run a command", subject: "bun run test -- terminal/reconnect", allowOnce: true, allowForChat: false, decline: true,
};

type Item = { id: string; runId?: string; approval: SupervisedToolApproval; submitting?: boolean };

function Chat({ items, onDecision, studio = true, composerKey = vi.fn(), chatId = "chat_a", readApprovalDiff }: {
  items: Item[];
  onDecision: (id: string, decision: string) => void;
  studio?: boolean;
  composerKey?: (event: React.KeyboardEvent) => void;
  chatId?: string;
  readApprovalDiff?: ReadChatApprovalDiff;
}) {
  return (
    <ChatApprovalDockProvider studio={studio} chatId={chatId} readApprovalDiff={readApprovalDiff} context="in matrix-os · Main computer" agent="claude">
      <div data-testid="transcript" style={{ overflowY: "auto" }}>
        {items.map((item) => (
          <SupervisedToolApprovalCard key={item.id} approval={item.approval} anchorId={`tool-approval-${item.id}`}
            runId={item.runId} approvalId={item.id} submitting={item.submitting} onDecision={(decision) => onDecision(item.id, decision)} />
        ))}
      </div>
      <div data-testid="composer-area">
        <SupervisedToolApprovalBar label="Waiting for you · Run a command" onReview={vi.fn()} />
        <ChatApprovalDock />
        <div data-slot="chat-composer"><textarea aria-label="Message" onKeyDown={composerKey} /></div>
      </div>
    </ChatApprovalDockProvider>
  );
}

const modEnter = { key: "Enter", ctrlKey: true };

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("Approve shortcut", () => {
  it("is ⌘↵ on macOS and Ctrl+↵ elsewhere, with no other modifier", () => {
    const key = { key: "Enter", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
    expect(isApproveShortcut({ ...key, metaKey: true }, true)).toBe(true);
    expect(isApproveShortcut({ ...key, ctrlKey: true }, true)).toBe(false);
    expect(isApproveShortcut({ ...key, ctrlKey: true }, false)).toBe(true);
    expect(isApproveShortcut({ ...key, ctrlKey: true, shiftKey: true }, false)).toBe(false);
    expect(isApproveShortcut(key, false)).toBe(false);
  });

  // Fault: the hint showed in the classic card, where nothing advertises or owns the shortcut.
  it("shows the ⌘↵ hint and aria-keyshortcuts in Studio only", () => {
    const view = render(<Chat items={[{ id: "a", approval: waiting }]} onDecision={vi.fn()} />);
    const dock = view.container.querySelector("[data-chat-approval-dock]")!;
    expect(within(dock as HTMLElement).getByRole("button", { name: "Approve" })).toHaveAttribute("aria-keyshortcuts", "Control+Enter");
    expect(dock.querySelector("kbd")).toHaveTextContent("Ctrl+Enter");
    expect(within(dock as HTMLElement).getByText("in matrix-os · Main computer")).toBeInTheDocument();
    cleanup();
    const classic = render(<Chat studio={false} items={[{ id: "a", approval: waiting }]} onDecision={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Allow once" })).not.toHaveAttribute("aria-keyshortcuts");
    expect(classic.container.querySelector("kbd")).toBeNull();
    expect(screen.queryByText("in matrix-os · Main computer")).toBeNull();
  });

  // Fault: ⌘↵ inside the card granted the session or Full access, or fired while a decision was in flight.
  it("approves once from inside the card, never while submitting or when Allow once is not offered", () => {
    const onDecision = vi.fn();
    const view = render(<Chat items={[{ id: "a", approval: { ...waiting, allowForChat: true } }]} onDecision={onDecision} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "Deny" }), modEnter);
    expect(onDecision.mock.calls).toEqual([["a", "approve"]]);
    view.rerender(<Chat items={[{ id: "a", approval: waiting, submitting: true }]} onDecision={onDecision} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "Deny" }), modEnter);
    view.rerender(<Chat items={[{ id: "a", approval: { ...waiting, allowOnce: false } }]} onDecision={onDecision} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "Deny" }), modEnter);
    expect(onDecision).toHaveBeenCalledTimes(1);
  });

  // Fault: the composer's ⌘↵ (send) was taken over in a Chat with nothing to approve.
  it("leaves the composer's ⌘↵ alone when no approval is waiting", () => {
    const composerKey = vi.fn();
    render(<Chat items={[{ id: "a", approval: { kind: "allowed", line: "Command allowed" } }]} onDecision={vi.fn()} composerKey={composerKey} />);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), modEnter);
    expect(composerKey).toHaveBeenCalledOnce();
  });

  it("approves the one waiting approval from the composer instead of sending", () => {
    const onDecision = vi.fn();
    const composerKey = vi.fn();
    render(<Chat items={[{ id: "a", approval: waiting }]} onDecision={onDecision} composerKey={composerKey} />);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), modEnter);
    expect(onDecision.mock.calls).toEqual([["a", "approve"]]);
    expect(composerKey).not.toHaveBeenCalled();
    // Plain Enter still belongs to the composer.
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), { key: "Enter" });
    expect(composerKey).toHaveBeenCalledOnce();
  });

  it("approves the oldest of several from the composer and moves focus to the next", () => {
    const onDecision = vi.fn();
    render(<Chat items={[{ id: "a", approval: waiting }, { id: "b", approval: waiting }]} onDecision={onDecision} />);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), modEnter);
    expect(onDecision.mock.calls).toEqual([["a", "approve"]]);
    const next = document.getElementById("tool-approval-b")!;
    expect(next.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toHaveTextContent("Approve");
  });

  // Fault: a second ⌘↵ while the first decision was in flight sent the draft, or approved twice.
  it("swallows the composer shortcut while the oldest is submitting, and yields it when the viewer cannot approve", () => {
    const onDecision = vi.fn();
    const composerKey = vi.fn();
    const view = render(<Chat items={[{ id: "a", approval: waiting, submitting: true }]} onDecision={onDecision} composerKey={composerKey} />);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), modEnter);
    expect(onDecision).not.toHaveBeenCalled();
    expect(composerKey).not.toHaveBeenCalled();
    view.rerender(<Chat items={[{ id: "a", approval: { ...waiting, allowOnce: false } }]} onDecision={onDecision} composerKey={composerKey} />);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), modEnter);
    expect(onDecision).not.toHaveBeenCalled();
    expect(composerKey).toHaveBeenCalledOnce();
  });

  it("leaves the classic composer's ⌘↵ alone even with an approval waiting", () => {
    const onDecision = vi.fn();
    const composerKey = vi.fn();
    render(<Chat studio={false} items={[{ id: "a", approval: waiting }]} onDecision={onDecision} composerKey={composerKey} />);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), modEnter);
    expect(onDecision).not.toHaveBeenCalled();
    expect(composerKey).toHaveBeenCalledOnce();
  });
});

describe("Studio approval copy (Figma 4.2 `3064:23226`)", () => {
  // Fault (QA :3890): Studio showed "Run a command · “echo hi”", an explanation sentence, Allow once / Not now and no
  // agent name, where Figma names the agent, puts the bare command in a mono box and says Approve / Deny.
  it("names the agent, shows the bare command in a mono box, and labels Approve, Approve for this chat, Deny", () => {
    const onDecision = vi.fn();
    const view = render(<Chat items={[{ id: "a", approval: { ...waiting, allowForChat: true } }]} onDecision={onDecision} />);
    const dock = view.container.querySelector<HTMLElement>("[data-chat-approval-dock]")!;
    expect(within(dock).getByText("claude wants to run a command")).toBeInTheDocument();
    expect(within(dock).getByText("bun run test -- terminal/reconnect").tagName).toBe("CODE");
    expect(within(dock).queryByText("Matrix wants to run a command on your computer.")).toBeNull();
    expect(within(dock).getAllByRole("button").map((button) => button.textContent)).toEqual(
      expect.arrayContaining(["Approve", "Approve for this chat", "Deny"]));
    fireEvent.click(within(dock).getByRole("button", { name: "Approve" }));
    fireEvent.click(within(dock).getByRole("button", { name: "Approve for this chat" }));
    fireEvent.click(within(dock).getByRole("button", { name: "Deny" }));
    expect(onDecision.mock.calls).toEqual([["a", "approve"], ["a", "approve_for_session"], ["a", "decline"]]);
    // Consent: while ⌘↵ is live the command and its hint stay on screen.
    expect(dock.querySelector("kbd")).not.toBeNull();
  });

  it("says Matrix when the host does not know the agent, and keeps the explanation when there is no command", () => {
    const { subject: _subject, ...plain } = waiting;
    const view = render(
      <ChatApprovalDockProvider studio>
        <SupervisedToolApprovalCard approval={plain} anchorId="tool-approval-a" onDecision={vi.fn()} />
        <ChatApprovalDock />
      </ChatApprovalDockProvider>,
    );
    const dock = view.container.querySelector<HTMLElement>("[data-chat-approval-dock]")!;
    expect(within(dock).getByText("Matrix wants to run a command")).toBeInTheDocument();
    expect(within(dock).getByText("Matrix wants to run a command on your computer.")).toBeInTheDocument();
  });

  it("keeps the classic card's copy", () => {
    render(<Chat studio={false} items={[{ id: "a", approval: waiting }]} onDecision={vi.fn()} />);
    expect(screen.getByText("Run a command · “bun run test -- terminal/reconnect”")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Allow once" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Not now" })).toBeInTheDocument();
    expect(screen.queryByText("claude wants to run a command")).toBeNull();
  });
});

const fileRequest = { ...waiting, ask: "update a file", subject: "src/settings.ts" } as const;
const fileDiff: Awaited<ReturnType<ReadChatApprovalDiff>> = {
  path: "src/settings.ts", truncated: false, hunks: [{ header: "@@ -1 +1 @@", lines: [
    { kind: "del", oldLine: 1, newLine: null, text: "old value" },
    { kind: "add", oldLine: null, newLine: 1, text: "new value" },
  ] }],
};

describe("Docked approval", () => {
  it("shows the exact working-tree diff before the docked file approval and retains both actions", async () => {
    const readApprovalDiff = vi.fn<ReadChatApprovalDiff>().mockResolvedValue(fileDiff);
    const onDecision = vi.fn();
    const view = render(<Chat items={[{ id: "edit_1", runId: "run_first", approval: fileRequest }]}
      readApprovalDiff={readApprovalDiff} onDecision={onDecision} />);
    const dock = view.container.querySelector<HTMLElement>("[data-chat-approval-dock]")!;
    const diff = await within(dock).findByRole("group", { name: "Changes to src/settings.ts" });
    expect(readApprovalDiff).toHaveBeenCalledWith({ chatId: "chat_a", runId: "run_first", approvalId: "edit_1" }, expect.any(AbortSignal));
    expect(diff.compareDocumentPosition(document.getElementById("tool-approval-edit_1")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(diff).getByText("new value")).toBeInTheDocument();
    expect(within(dock).getByText("src/settings.ts", { selector: "code" }).closest(".ph-no-capture")).toContainElement(diff);
    fireEvent.click(within(dock).getByRole("button", { name: "Approve" }));
    fireEvent.click(within(dock).getByRole("button", { name: "Deny" }));
    expect(onDecision.mock.calls).toEqual([["edit_1", "approve"], ["edit_1", "decline"]]);
  });

  it("aborts a file read when the dock changes Chats and skips the command now at the dock", async () => {
    let resolveOld!: (result: typeof fileDiff) => void;
    const pending = new Promise<typeof fileDiff>((resolve) => { resolveOld = resolve; });
    const readApprovalDiff = vi.fn<ReadChatApprovalDiff>().mockReturnValue(pending);
    const onDecision = vi.fn();
    const view = render(<Chat items={[{ id: "edit_1", runId: "run_first", approval: fileRequest }]}
      readApprovalDiff={readApprovalDiff} onDecision={onDecision} />);
    expect(readApprovalDiff).toHaveBeenCalledTimes(1);
    const signal = readApprovalDiff.mock.calls[0]![1];
    view.rerender(<Chat chatId="chat_b" items={[{ id: "cmd_2", runId: "run_second", approval: waiting }]}
      readApprovalDiff={readApprovalDiff} onDecision={onDecision} />);
    expect(signal.aborted).toBe(true);
    await act(async () => { resolveOld(fileDiff); });
    expect(readApprovalDiff).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("new value")).toBeNull();
    expect(screen.getByRole("button", { name: "Approve" })).toBeVisible();
  });

  // Fault: every waiting card docked, a newer one took the dock, or settled cards left the transcript.
  it("docks the oldest waiting approval above the composer and keeps a marker in its place", () => {
    const view = render(<Chat items={[
      { id: "done", approval: { kind: "allowed", line: "Command allowed" } },
      { id: "a", approval: waiting },
      { id: "b", approval: { ...waiting, title: "Read a file" } },
    ]} onDecision={vi.fn()} />);
    const dock = view.container.querySelector("[data-chat-approval-dock]") as HTMLElement;
    const transcript = screen.getByTestId("transcript");
    expect(dock.contains(document.getElementById("tool-approval-a"))).toBe(true);
    expect(transcript.contains(document.getElementById("tool-approval-b"))).toBe(true);
    expect(within(transcript).getByText("Command allowed")).toBeInTheDocument();
    const marker = within(transcript).getByRole("button", { name: "Waiting for your approval below" });
    // The marker stands where the docked card was: after the settled line, before the newer card.
    expect(within(transcript).getByText("Command allowed").compareDocumentPosition(marker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(marker.compareDocumentPosition(document.getElementById("tool-approval-b")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The dock replaces the "Waiting for you" bar.
    expect(screen.queryByText("Waiting for you · Run a command")).toBeNull();
    fireEvent.click(marker);
    expect(document.activeElement).toBe(within(dock).getByRole("button", { name: "Approve" }));
  });

  it("hands the dock to the next waiting approval once the docked one settles", () => {
    const items: Item[] = [{ id: "a", approval: waiting }, { id: "b", approval: waiting }];
    const view = render(<Chat items={items} onDecision={vi.fn()} />);
    view.rerender(<Chat items={[{ id: "a", approval: { kind: "allowed", line: "Command allowed" } }, items[1]!]} onDecision={vi.fn()} />);
    const dock = view.container.querySelector("[data-chat-approval-dock]") as HTMLElement;
    expect(dock.contains(document.getElementById("tool-approval-b"))).toBe(true);
    expect(within(screen.getByTestId("transcript")).getByText("Command allowed")).toBeInTheDocument();
  });

  it("keeps the classic layout inline with no dock or marker", () => {
    const view = render(<Chat studio={false} items={[{ id: "a", approval: waiting }]} onDecision={vi.fn()} />);
    expect(view.container.querySelector("[data-chat-approval-dock]")).toBeNull();
    expect(screen.getByTestId("transcript").contains(document.getElementById("tool-approval-a"))).toBe(true);
    expect(screen.queryByRole("button", { name: "Waiting for your approval below" })).toBeNull();
    expect(screen.getByText("Waiting for you · Run a command")).toBeInTheDocument();
  });

  // Fault: a card above the viewport shrank to its marker and the text the reader was on jumped up.
  it("keeps the reader's place when a card above the viewport docks", () => {
    const heights = { card: 160, marker: 28 };
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.dataset.testid === "transcript") return { top: 0, bottom: 400, height: 400 } as DOMRect;
      if (this.hasAttribute("data-approval-slot")) {
        const height = this.querySelector("[data-approval-marker]") ? heights.marker : heights.card;
        return { top: -300, bottom: -300 + height, height } as DOMRect;
      }
      return { top: 0, bottom: 0, height: 0 } as DOMRect;
    });
    const view = render(<Chat items={[]} onDecision={vi.fn()} />);
    const transcript = screen.getByTestId("transcript");
    transcript.scrollTop = 500;
    view.rerender(<Chat items={[{ id: "a", approval: waiting }]} onDecision={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Waiting for your approval below" })).toBeInTheDocument();
    expect(transcript.scrollTop).toBe(500 - (heights.card - heights.marker));
  });
});
