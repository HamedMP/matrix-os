// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ChatModelPicker } from "../../../packages/ui/src/chat/composer/ChatModelPicker.js";
import { ChatEffortControl } from "../../../packages/ui/src/chat/composer/ChatEffortControl.js";
import { findEffortOption } from "../../../packages/ui/src/chat/composer/effort-option.js";

afterEach(cleanup);
const base = { choices: [], selected: null, triggerIcon: null, onSelect: vi.fn(), onOpenSettings: vi.fn() };

// Fault: the compact trigger hides where the chat runs, or drops the effort.
it("shows the model with muted effort and keeps the full route in the tooltip", () => {
  render(<ChatModelPicker {...base} label="Opus 5 · Claude · your account" compactLabel={{ model: "Opus 5", effort: "High" }} />);
  const trigger = screen.getByRole("button", { name: "Choose model and provider" });
  expect(trigger.getAttribute("title")).toBe("Opus 5 · Claude · your account");
  expect(trigger.querySelector('[data-slot="provider-model-label"]')?.textContent).toBe("Opus 5High");
  cleanup();
  render(<ChatModelPicker {...base} label="Opus 5 · Matrix AI" />);
  expect(screen.getByRole("button", { name: "Choose model and provider" }).querySelector('[data-slot="provider-model-label"]')?.textContent).toBe("Opus 5 · Matrix AI");
});

it("picks effort with a segmented control and finds the effort option", () => {
  const onChange = vi.fn();
  render(<ChatEffortControl value="high" options={[{ value: "low", label: "Low" }, { value: "medium", label: "Medium" }, { value: "high", label: "High" }]} onChange={onChange} />);
  expect(screen.getByRole("radio", { name: "High" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByRole("radio", { name: "Low" }));
  expect(onChange).toHaveBeenCalledWith("low");
  const options = [{ id: "speed", kind: "enum", label: "Speed", placement: "composer" }, { id: "reasoning_effort", kind: "enum", label: "Effort", placement: "composer" }, { id: "effort", kind: "enum", placement: "advanced" }];
  expect(findEffortOption(options)?.id).toBe("reasoning_effort");
  expect(findEffortOption(options.slice(0, 1))).toBeUndefined();
});
