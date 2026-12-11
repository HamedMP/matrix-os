// @vitest-environment jsdom

import React, { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SharedChatComposer } from "../../desktop/src/renderer/src/features/chat/SharedChatComposer";
import { setSharedComposerText } from "./shared-chat-composer-test-utils";

vi.mock("../../desktop/src/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({
  useDesktopStudioV2Chat: () => true,
}));

afterEach(cleanup);

function StudioDraft({ onSubmit = vi.fn(), onAbort, busy = false }: Partial<Pick<React.ComponentProps<typeof SharedChatComposer>, "onSubmit" | "onAbort" | "busy">> = {}) {
  const [value, setValue] = useState("");
  return <SharedChatComposer value={value} onChange={setValue} onSubmit={onSubmit} busy={busy} onAbort={onAbort}
    catalog={{ revision: "test", drivers: [], instances: [] }} selection={null} onSelectionChange={vi.fn()}
    instanceLocked={false} onAttach={vi.fn()} attachmentsEnabled={false}
    resources={[{ kind: "project", id: "matrix-os", label: "Matrix OS" }]}
    leadingControls={<button type="button">Choose project</button>} />;
}

it("exposes smoke targets on the visible Studio contenteditable and Send action", async () => {
  const onSubmit = vi.fn();
  const onAbort = vi.fn();
  const { container, rerender } = render(<StudioDraft onSubmit={onSubmit} onAbort={onAbort} />);
  const composer = within(container.querySelector<HTMLElement>("[data-studio-chat]")!);
  const editor = composer.getByTestId("studio-chat-composer");
  const send = composer.getByTestId("studio-chat-send");
  expect(editor).toBe(composer.getByRole("textbox", { name: "Message chat" }));
  expect(editor).toHaveAttribute("contenteditable", "true");
  expect(editor).toBeVisible();
  expect(send).toBe(composer.getByRole("button", { name: "Send" }));
  expect(send).toBeVisible();
  expect(send).toBeDisabled();
  await setSharedComposerText(editor, "A scoped smoke draft");
  expect(send).toBeEnabled();
  fireEvent.click(send);
  expect(onSubmit).toHaveBeenCalledOnce();

  rerender(<StudioDraft onSubmit={onSubmit} onAbort={onAbort} busy />);
  expect(composer.getByRole("button", { name: "Stop" })).toBeVisible();
  expect(composer.queryByTestId("studio-chat-send")).toBeNull();
});

// Fault: empty Studio chat renders the legacy prompt card before a model is chosen.
it("keeps Studio’s draft controls and context visible while model selection is unresolved", async () => {
  const { container } = render(<StudioDraft />);
  const card = container.querySelector(".prompt-card");
  expect(screen.getByText("Ask anything. @ files, / commands")).toBeTruthy();
  expect(card?.closest("[data-studio-chat]")).toBeTruthy();
  expect(card?.querySelector(".border-t")).toBeNull();
  expect((screen.getByRole("button", { name: "Attach files" }) as HTMLButtonElement).disabled).toBe(true);
  expect(card?.contains(screen.getByRole("button", { name: "Choose project" }))).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Add context" }));
  expect(await screen.findByRole("option", { name: /Matrix OS.*project/i })).toBeTruthy();
});

// Fault (R10, Figma 3b.2): with no speech service the Studio composer drops its mic instead of saying why.
it("shows the mic just before Send, disabled as 'Dictation unavailable', when speech cannot run", () => {
  render(<StudioDraft />);
  const mic = screen.getByRole("button", { name: "Dictation unavailable" }) as HTMLButtonElement;
  expect(mic.disabled).toBe(true);
  const send = screen.getByRole("button", { name: /send/i });
  expect(mic.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

// Fault: dropping the M5.4 menu's settings gear also dropped the harness's own setup actions.
it("keeps provider setup available from the Studio model menu through the harness's setup actions", async () => {
  const onProviderSetup = vi.fn();
  const support = { rootChat: true, resume: true, cancellation: true, attachments: ["file"], tools: [], approvals: false, userInput: false,
    worktrees: "optional", resources: ["project"], interactionModes: ["default"], permissionModes: ["supervised"] };
  const catalog = { revision: "setup", drivers: [{ kind: "codex", displayName: "Codex", adapterVersion: "1.0.0", capabilityClass: "coding_agent" }],
    instances: [{ id: "codex_default", driverKind: "codex", displayName: "Codex", availability: "auth_required", unavailabilityReason: "authentication_required",
      workspaceRequirement: "project_optional", catalogRevision: "setup", models: [], options: [], skills: [], commands: [],
      setupActions: [{ id: "connect", kind: "open_settings", label: "Connect Codex" }], supports: support }] } as unknown as React.ComponentProps<typeof SharedChatComposer>["catalog"];
  render(<SharedChatComposer value="" onChange={vi.fn()} onSubmit={vi.fn()} busy={false} catalog={catalog} selection={null}
    onSelectionChange={vi.fn()} instanceLocked={false} onProviderSetup={onProviderSetup} />);
  expect(screen.queryByRole("button", { name: "Open Agents & providers settings" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
  fireEvent.click(await screen.findByRole("button", { name: "Connect Codex" }));
  expect(onProviderSetup).toHaveBeenCalledWith(expect.objectContaining({ id: "codex_default" }), expect.objectContaining({ id: "connect" }));
  expect(screen.queryByRole("button", { name: "Open Agents & providers settings" })).toBeNull();
});
