// @vitest-environment jsdom

import React, { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SharedChatComposer } from "../../desktop/src/renderer/src/features/chat/SharedChatComposer";

vi.mock("../../desktop/src/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({
  useDesktopStudioV2Chat: () => true,
}));

afterEach(cleanup);

function StudioDraft() {
  const [value, setValue] = useState("");
  return <SharedChatComposer value={value} onChange={setValue} onSubmit={vi.fn()} busy={false}
    catalog={{ revision: "test", drivers: [], instances: [] }} selection={null} onSelectionChange={vi.fn()}
    instanceLocked={false} onAttach={vi.fn()} attachmentsEnabled={false}
    resources={[{ kind: "project", id: "matrix-os", label: "Matrix OS" }]}
    leadingControls={<button type="button">Choose project</button>} />;
}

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

it("keeps provider setup available from the Studio model menu", async () => {
  render(<StudioDraft />);
  expect(screen.queryByRole("button", { name: "Open Agents & providers settings" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
  expect(await screen.findByRole("button", { name: "Open Agents & providers settings" })).toBeTruthy();
});
