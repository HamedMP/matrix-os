// @vitest-environment jsdom
import React, { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CanonicalProviderCatalogSchema, type CanonicalChatDetailResponse, type CanonicalProviderCatalog } from "@matrix-os/contracts";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";

// Figma 83.5 Plan card in the Electron Studio Chat: the latest completed Plan run's reply shows as the Plan card with
// the only Approve plan. Approve goes through the composer's Plan approve path (Act-mode follow-up), ⌘↵ (Ctrl+↵) on
// the card approves, Edit puts the plan in the composer and Keep planning focuses it.
const flags = vi.hoisted(() => ({ chat: true }));
vi.mock("../../desktop/src/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({ useDesktopStudioV2Chat: () => flags.chat }));
vi.mock("../../desktop/src/renderer/src/features/studio/use-desktop-studio-flags", () => ({ useDesktopFlagLookup: () => () => false }));
const { ConversationTranscript } = await import("../../desktop/src/renderer/src/components/conversation/transcript");
const { SharedChatComposer } = await import("../../desktop/src/renderer/src/features/chat/SharedChatComposer");
const { canonicalChatPresentation } = await import("../../desktop/src/renderer/src/features/chat/canonical-chat-presentation");
const { useDesktopPlanReply } = await import("../../desktop/src/renderer/src/features/chat/use-desktop-plan-reply");

const PLAN = "## Reconnect fix\n\n1. Read reconnect.ts\n2. Add a backoff test\n3. Fix the timer";

function detail(mode: string): CanonicalChatDetailResponse {
  const { snapshot } = createCanonicalChatFixture("completed");
  const run = { ...snapshot.runs[0]!, interactionMode: mode };
  const reply = { id: "msg_plan", chatId: run.chatId, seq: 2, role: "assistant" as const, state: "committed" as const, turnId: run.turnId, runId: run.id,
    parts: [{ type: "text" as const, text: PLAN }], createdAt: snapshot.messages[0]!.createdAt };
  return { ...snapshot, runs: [run], messages: [...snapshot.messages, reply] } as CanonicalChatDetailResponse;
}

const catalog: CanonicalProviderCatalog = CanonicalProviderCatalogSchema.parse({
  revision: "plan",
  drivers: [{ kind: "claude_code", displayName: "Claude", adapterVersion: "1.0.0", capabilityClass: "coding_agent" }],
  instances: [{
    id: "claude_default", driverKind: "claude_code", displayName: "Claude", availability: "available", workspaceRequirement: "project_optional",
    models: [{ id: "opus-5", displayName: "Opus 5", availability: "available", capabilities: ["tools"], supportsVision: false, supportsToolUse: true }],
    options: [], skills: [], commands: [], setupActions: [],
    supports: { rootChat: true, resume: true, cancellation: true, attachments: ["file"], tools: [], approvals: true, userInput: false,
      worktrees: "optional", resources: ["project"], interactionModes: ["default", "review"], permissionModes: ["supervised"] },
    catalogRevision: "plan",
  }],
});
const selection = { instanceId: "claude_default", model: "opus-5", options: [], interactionMode: "review", permissionMode: "supervised" } as never;

function Chat({ onSubmit, mode = "review" }: { onSubmit: (submission: unknown) => void; mode?: string }) {
  const [value, setValue] = useState("");
  const [focus, setFocus] = useState(0);
  const chat = detail(mode);
  const turns = canonicalChatPresentation(chat);
  const plan = useDesktopPlanReply({ detail: chat, turns, activeRun: false, draft: value, setDraft: setValue, focusComposer: () => setFocus((request) => request + 1) });
  return (
    <>
      <ConversationTranscript turns={turns} callbacks={{ copyText: vi.fn(), ...plan.callbacks }} />
      <output data-testid="draft">{value}</output>
      <SharedChatComposer value={value} onChange={setValue} onSubmit={onSubmit} busy={false} catalog={catalog} selection={selection}
        onSelectionChange={vi.fn()} instanceLocked={false} canSubmit chatId={chat.chat.id} focusRequestId={focus}
        planApprovable planApproveRequest={plan.approveRequest} />
    </>
  );
}

async function planCard() {
  return screen.findByRole("region", { name: "Plan: Reconnect fix" });
}

beforeEach(() => {
  flags.chat = true;
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Electron Studio Chat plan card (Figma 83.5)", () => {
  // Fault: the plan stayed a plain reply, or a second Approve stayed in the composer.
  it("shows the Plan reply as the Plan card with the only Approve plan, approving through the Plan path", async () => {
    const onSubmit = vi.fn();
    render(<Chat onSubmit={onSubmit} />);
    const card = await planCard();
    expect(within(card).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["1Read reconnect.ts", "2Add a backoff test", "3Fix the timer"]);
    expect(screen.getAllByRole("button", { name: /^Approve plan/ })).toHaveLength(1);
    fireEvent.click(within(card).getByRole("button", { name: /^Approve plan/ }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ text: "Go ahead with the plan.", interactionMode: "default" })));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  // Fault: ⌘↵ on the card did nothing, or fired twice.
  it("approves once with Ctrl+Enter from inside the card", async () => {
    const onSubmit = vi.fn();
    render(<Chat onSubmit={onSubmit} />);
    const card = await planCard();
    fireEvent.keyDown(within(card).getByRole("button", { name: "Edit plan" }), { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ text: "Go ahead with the plan.", interactionMode: "default" }));
  });

  // Fault: Edit or Keep planning left the composer untouched; Approve stayed enabled over a draft.
  it("puts the plan in the composer on Edit, focuses the composer on Keep planning, and blocks Approve over a draft", async () => {
    render(<Chat onSubmit={vi.fn()} />);
    const card = await planCard();
    const editor = screen.getByRole("textbox", { name: "Message chat", hidden: true });
    fireEvent.click(within(card).getByRole("button", { name: "Keep planning" }));
    await waitFor(() => expect(editor.contains(document.activeElement)).toBe(true));
    fireEvent.click(within(card).getByRole("button", { name: "Edit plan" }));
    await waitFor(() => expect(screen.getByTestId("draft").textContent).toBe(PLAN));
    expect(within(card).getByRole("button", { name: /^Approve plan/ })).toBeDisabled();
    expect(within(card).getByRole("status")).toHaveTextContent("Send or clear your draft first");
  });

  it("leaves a reply from an ordinary (Act) run as a plain reply", async () => {
    render(<Chat onSubmit={vi.fn()} mode="default" />);
    await screen.findByText("Fix the timer");
    expect(screen.queryByRole("region", { name: /^Plan/ })).toBeNull();
  });
});
