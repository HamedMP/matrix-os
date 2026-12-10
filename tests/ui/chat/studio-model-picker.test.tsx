// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CanonicalProviderCatalog } from "@matrix-os/contracts";
import type { CanonicalProviderChoice } from "../../../packages/ui/src/canonical-provider-choice.js";
import { StudioModelPickerContent } from "../../../packages/ui/src/chat/composer/StudioModelPicker.js";

afterEach(cleanup);

const support = {
  rootChat: true, resume: true, cancellation: true, attachments: ["file"] as const,
  tools: [], approvals: false, userInput: false, worktrees: "optional" as const,
  resources: ["file"] as const, interactionModes: ["default"], permissionModes: ["supervised"],
};
const base = {
  interactionMode: "default", interactionModes: ["default"], permissionMode: "supervised", permissionModes: ["supervised"],
  options: [], selectedOptions: [], supportsFileAttachments: true,
} as const;
const opus: CanonicalProviderChoice = { ...base, instanceId: "claude_default", driverKind: "claude", harnessLabel: "Claude", modelId: "opus-5", modelLabel: "Opus 5" } as CanonicalProviderChoice;
const sonnet: CanonicalProviderChoice = { ...opus, modelId: "sonnet-5", modelLabel: "Sonnet 5" };
const pickle: CanonicalProviderChoice = { ...base, instanceId: "opencode_default", driverKind: "opencode", harnessLabel: "OpenCode", modelId: "big-pickle", modelLabel: "Big Pickle" } as CanonicalProviderChoice;
const model = (id: string, displayName: string) => ({ id, displayName, availability: "available" as const, capabilities: [], supportsVision: false, supportsToolUse: true });
const catalog: CanonicalProviderCatalog = {
  revision: "studio-picker",
  drivers: [
    { kind: "claude", displayName: "Claude", adapterVersion: "1", capabilityClass: "coding_agent" },
    { kind: "opencode", displayName: "OpenCode", adapterVersion: "1", capabilityClass: "coding_agent" },
    { kind: "codex", displayName: "Codex", adapterVersion: "1", capabilityClass: "coding_agent" },
  ],
  instances: [
    { id: "claude_default", driverKind: "claude", displayName: "Claude", availability: "available", workspaceRequirement: "project_optional",
      catalogRevision: "studio-picker", models: [model("opus-5", "Opus 5"), model("sonnet-5", "Sonnet 5")], options: [], skills: [], commands: [], setupActions: [], supports: support },
    { id: "opencode_default", driverKind: "opencode", displayName: "OpenCode", availability: "available", workspaceRequirement: "project_optional",
      catalogRevision: "studio-picker", models: [model("big-pickle", "Big Pickle")], options: [], skills: [], commands: [], setupActions: [], supports: support },
    { id: "codex_default", driverKind: "codex", displayName: "Codex", availability: "auth_required", unavailabilityReason: "authentication_required",
      workspaceRequirement: "project_optional", catalogRevision: "studio-picker", models: [], options: [], skills: [], commands: [],
      setupActions: [{ id: "connect", kind: "open_settings", label: "Connect Codex" }], supports: support },
  ],
} as CanonicalProviderCatalog;
const choices = [opus, sonnet, pickle];

describe("Studio model picker (mobile M5.4 3223:6297 on desktop)", () => {
  it("heads with the chat and computer, and drops the computer when it is unknown", () => {
    const view = render(<StudioModelPickerContent catalog={catalog} choices={choices} selected={opus} onSelect={vi.fn()} computerLabel="Main computer" />);
    expect(screen.getByRole("heading", { name: "Choose model" })).toBeTruthy();
    expect(screen.getByText("For this chat · Main computer")).toBeTruthy();
    view.rerender(<StudioModelPickerContent catalog={catalog} choices={choices} selected={opus} onSelect={vi.fn()} />);
    expect(screen.getByText("For this chat")).toBeTruthy();
  });

  it("names each harness as a chip, starts on the selected one and switches the model list", () => {
    const onSelect = vi.fn();
    render(<StudioModelPickerContent catalog={catalog} choices={choices} selected={opus} onSelect={onSelect} />);
    const harnesses = screen.getByRole("radiogroup", { name: "Harness" });
    expect(within(harnesses).getAllByRole("radio").map((chip) => chip.textContent)).toEqual(["Claude", "OpenCode", "Codex"]);
    expect(within(harnesses).getByRole("radio", { name: /Claude/ })).toHaveAttribute("aria-checked", "true");
    const models = screen.getByRole("listbox", { name: "Models" });
    expect(within(models).getAllByRole("option").map((row) => row.querySelector(".st-model-name")?.textContent)).toEqual(["Opus 5", "Sonnet 5"]);
    expect(within(models).getByRole("option", { name: /Opus 5/ })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(within(harnesses).getByRole("radio", { name: /OpenCode/ }));
    fireEvent.click(within(screen.getByRole("listbox", { name: "Models" })).getByRole("option", { name: /Big Pickle/ }));
    expect(onSelect).toHaveBeenCalledWith(pickle);
  });

  it("moves through models with the arrow keys and picks with Enter", () => {
    const onSelect = vi.fn();
    render(<StudioModelPickerContent catalog={catalog} choices={choices} selected={opus} onSelect={onSelect} />);
    const first = screen.getByRole("option", { name: /Opus 5/ });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("option", { name: /Sonnet 5/ }));
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith(sonnet);
  });

  it("offers setup for a harness that needs sign-in instead of an empty list", () => {
    const onSetupAction = vi.fn();
    render(<StudioModelPickerContent catalog={catalog} choices={choices} selected={opus} onSelect={vi.fn()} onSetupAction={onSetupAction} />);
    fireEvent.click(screen.getByRole("radio", { name: /Codex/ }));
    fireEvent.click(screen.getByRole("button", { name: "Connect Codex" }));
    expect(onSetupAction).toHaveBeenCalledWith(catalog.instances[2], catalog.instances[2]!.setupActions[0]);
  });

  it("keeps a started chat on its harness and says how to switch", () => {
    const onNewChat = vi.fn();
    render(<StudioModelPickerContent catalog={catalog} choices={choices} selected={opus} lockedInstanceId="claude_default" onSelect={vi.fn()} onNewChat={onNewChat} />);
    expect(screen.getByRole("radio", { name: /OpenCode/ })).toBeDisabled();
    expect(screen.getByText("This chat keeps its agent. Start a new chat to switch.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    expect(onNewChat).toHaveBeenCalled();
  });

  // Fault: a local login check that goes stale keeps saying "found" (labels read Date.now() but nothing re-renders).
  it("relabels a harness when its local login observation expires", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-09T18:00:00.000Z"));
      const observed = { ...catalog, instances: catalog.instances.map((instance) => instance.id === "claude_default"
        ? { ...instance, localObservation: { state: "present_unverified" as const, checkedAt: new Date().toISOString(), staleAfter: new Date(Date.now() + 5_000).toISOString() } }
        : instance) } as CanonicalProviderCatalog;
      render(<StudioModelPickerContent catalog={observed} choices={choices} selected={opus} onSelect={vi.fn()} />);
      expect(screen.getByRole("radio", { name: "Claude, Local login found; access not verified" })).toBeTruthy();
      act(() => { vi.advanceTimersByTime(5_001); });
      expect(screen.getByRole("radio", { name: "Claude, Local login last found; access not verified" })).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });

  it("shows effort as a segmented control and the paid-through source from the host", () => {
    const onChange = vi.fn();
    render(<StudioModelPickerContent catalog={catalog} choices={choices} selected={opus} onSelect={vi.fn()}
      effort={{ value: "high", options: [{ value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }], onChange }}
      paidThrough="Claude Max · hamed@" />);
    const effort = screen.getByRole("radiogroup", { name: "Effort" });
    expect(within(effort).getByRole("radio", { name: "High" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(effort).getByRole("radio", { name: "Low" }));
    expect(onChange).toHaveBeenCalledWith("low");
    expect(screen.getByText("Paid through")).toBeTruthy();
    expect(screen.getByText("Claude Max · hamed@")).toBeTruthy();
  });
});
