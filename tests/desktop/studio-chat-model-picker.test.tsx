// @vitest-environment jsdom

import React, { useState } from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CanonicalProviderCatalogSchema } from "@matrix-os/contracts";
import { SharedChatComposer } from "../../desktop/src/renderer/src/features/chat/SharedChatComposer";
import type { CanonicalComposerSelection } from "../../desktop/src/renderer/src/features/chat/canonical-composer-state";

// Figma M5.4 `3223:6297` on Electron Desktop's Studio composer: the model menu is the Studio picker content
// (Choose model · harness chips · models · Effort · Paid through), 380 px, with no footer and no settings gear.
const flag = vi.hoisted(() => ({ studio: true }));
vi.mock("../../desktop/src/renderer/src/features/chat/use-desktop-studio-v2-chat", () => ({
  useDesktopStudioV2Chat: () => flag.studio,
}));

afterEach(() => { cleanup(); flag.studio = true; });

const catalog = CanonicalProviderCatalogSchema.parse({
  revision: "studio_picker",
  drivers: [{ kind: "claude_code", displayName: "Claude", adapterVersion: "1.0.0", capabilityClass: "coding_agent" }],
  instances: [{
    id: "claude_default", driverKind: "claude_code", displayName: "Claude", availability: "available", connectionLabel: "Claude Max",
    workspaceRequirement: "project_optional",
    models: [
      { id: "opus-5", displayName: "Opus 5", availability: "available", capabilities: ["tools"], supportsVision: false, supportsToolUse: true },
      { id: "sonnet-5", displayName: "Sonnet 5", availability: "available", capabilities: ["tools"], supportsVision: false, supportsToolUse: true },
    ],
    options: [{ id: "effort", label: "Effort", kind: "enum", placement: "composer",
      values: [{ value: "low", label: "Low" }, { value: "high", label: "High" }], defaultValue: "high" }],
    skills: [], commands: [], setupActions: [],
    supports: { rootChat: true, resume: true, cancellation: true, attachments: ["file"], tools: [], approvals: true, userInput: false,
      worktrees: "optional", resources: ["project"], interactionModes: ["default"], permissionModes: ["supervised", "full_access"] },
    catalogRevision: "studio_picker",
  }],
});

const initial: CanonicalComposerSelection = {
  instanceId: "claude_default", model: "opus-5", options: [{ id: "effort", value: "high" }],
  interactionMode: "default", permissionMode: "supervised",
} as CanonicalComposerSelection;

function Composer({ onSelectionChange = vi.fn() }: { onSelectionChange?: (selection: CanonicalComposerSelection) => void }) {
  const [value, setValue] = useState("");
  const [selection, setSelection] = useState(initial);
  return <SharedChatComposer value={value} onChange={setValue} onSubmit={vi.fn()} busy={false}
    catalog={catalog} selection={selection} instanceLocked={false}
    onSelectionChange={(next) => { setSelection(next); onSelectionChange(next); }} />;
}

// Fault: the Studio composer kept the classic two-pane menu (footer, gear) instead of M5.4's content.
it("opens the Studio picker content at 380 px with effort and paid-through, and no footer or gear", async () => {
  const onSelectionChange = vi.fn();
  render(<Composer onSelectionChange={onSelectionChange} />);
  expect(screen.queryByRole("button", { name: "Open Agents & providers settings" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
  const menu = await screen.findByRole("heading", { name: "Choose model" }).then((heading) => heading.closest<HTMLElement>('[data-slot="provider-model-picker"]')!);
  expect(menu.className).toContain("w-[380px]");
  expect(menu).toHaveAttribute("data-variant", "studio");
  expect(within(menu).queryByRole("button", { name: "Open Agents & providers settings" })).toBeNull();
  expect(within(menu).getByText("Paid through").nextElementSibling).toHaveTextContent("Claude Max");
  const effort = within(menu).getByRole("radiogroup", { name: "Effort" });
  expect(within(effort).getByRole("radio", { name: "High" })).toHaveAttribute("aria-checked", "true");
  fireEvent.click(within(effort).getByRole("radio", { name: "Low" }));
  expect(onSelectionChange).toHaveBeenLastCalledWith(expect.objectContaining({ options: [{ id: "effort", value: "low" }] }));
  expect(screen.getByRole("button", { name: "Choose model and provider" }).querySelector('[data-slot="provider-model-label"]')).toHaveTextContent("Opus 5Low");
});

// Fault: picking a model in the Studio content did not reach the chat's selection, or left the menu open.
it("selects a model from the Studio list and closes the menu", async () => {
  const onSelectionChange = vi.fn();
  render(<Composer onSelectionChange={onSelectionChange} />);
  fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
  const models = await screen.findByRole("listbox", { name: "Models" });
  fireEvent.click(within(models).getByRole("option", { name: /Sonnet 5/ }));
  expect(onSelectionChange).toHaveBeenLastCalledWith(expect.objectContaining({ instanceId: "claude_default", model: "sonnet-5" }));
  expect(screen.queryByRole("heading", { name: "Choose model" })).toBeNull();
});

// Fault: the Studio switch leaked into the classic composer.
it("keeps the classic picker and its settings gear outside Studio", async () => {
  flag.studio = false;
  render(<Composer />);
  expect(screen.getByRole("button", { name: "Open Agents & providers settings" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Choose model and provider" }));
  const menu = await screen.findByRole("dialog");
  expect(within(menu).queryByRole("heading", { name: "Choose model" })).toBeNull();
  expect(menu).not.toHaveAttribute("data-variant", "studio");
});
