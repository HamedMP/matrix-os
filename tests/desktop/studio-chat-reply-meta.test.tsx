// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanonicalChatDetailResponse, CanonicalChatMessage, CanonicalProviderCatalog } from "@matrix-os/contracts";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";

// Figma 34.12 / 3b.3 in the Electron Studio Chat: under a settled reply, the copy glyph and "<model> · <run time>".
const flags = vi.hoisted(() => ({ chat: true }));
vi.mock("../../desktop/src/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({ useDesktopStudioV2Chat: () => flags.chat }));
vi.mock("../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags", () => ({ useDesktopFlagLookup: () => () => false }));
const { ConversationTranscript } = await import("../../desktop/src/renderer/src/components/conversation/transcript");
const { canonicalChatPresentation } = await import("../../desktop/src/renderer/src/features/chat/canonical-chat-presentation");
const { useDesktopReplyMeta } = await import("../../desktop/src/renderer/src/features/chat/desktop-reply-meta");

const catalog = { revision: "r", drivers: [], instances: [{ id: "codex_fixture", models: [{ id: "gpt-5.6-sol", displayName: "GPT-5.6" }] }] } as unknown as CanonicalProviderCatalog;

function detail(state: "completed" | "running"): CanonicalChatDetailResponse {
  const { snapshot } = createCanonicalChatFixture(state);
  const run = { ...snapshot.runs[0]!, startedAt: "2026-12-09T10:00:00.000Z", ...(state === "completed" ? { completedAt: "2026-12-09T10:00:14.000Z" } : {}) };
  const answer = { id: "msg_answer", chatId: run.chatId, seq: 2, role: "assistant", state: state === "completed" ? "committed" : "streaming", turnId: run.turnId, runId: run.id,
    parts: [{ type: "text", text: "Fixed: the timer now resets." }], createdAt: run.startedAt } as CanonicalChatMessage;
  return { ...snapshot, runs: [run], messages: [...snapshot.messages, answer] } as unknown as CanonicalChatDetailResponse;
}

function Chat({ chat, copyText }: { chat: CanonicalChatDetailResponse; copyText: (text: string) => Promise<void> }) {
  const renderMessageMeta = useDesktopReplyMeta(chat, catalog, copyText);
  return <ConversationTranscript turns={canonicalChatPresentation(chat)} callbacks={{ copyText, renderMessageMeta }} />;
}

beforeEach(() => {
  flags.chat = true;
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Electron Studio Chat reply meta (Figma 34.12)", () => {
  // Fault (QA 3b.3): the settled reply had no "copy · model · time" row.
  it("shows the run's model and time under the settled reply and copies the reply", async () => {
    const copyText = vi.fn(async () => undefined);
    const { container } = render(<Chat chat={detail("completed")} copyText={copyText} />);
    expect(container.querySelector("[data-chat-reply-meta]")).toHaveTextContent("GPT-5.6 · 14s");
    fireEvent.click(screen.getByRole("button", { name: "Copy reply" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith("Fixed: the timer now resets."));
  });

  // Fault: the row showed on a streaming turn.
  it("shows no meta row while the run is still going", () => {
    const { container } = render(<Chat chat={detail("running")} copyText={vi.fn(async () => undefined)} />);
    expect(container.querySelector("[data-chat-reply-meta]")).toBeNull();
  });

  it("keeps the classic Chat without a meta row", () => {
    flags.chat = false;
    const { container } = render(<Chat chat={detail("completed")} copyText={vi.fn(async () => undefined)} />);
    expect(screen.getByText("Fixed: the timer now resets.")).toBeInTheDocument();
    expect(container.querySelector("[data-chat-reply-meta]")).toBeNull();
  });
});
