// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AppearanceLayout, AppearanceMaterial, AppearanceMotion } from "../../packages/ui/src/settings/appearance/AppearanceRows";

// Figma 3g.13 Layout / Material / Motion (t14m decisions): Default view = the remembered presentation (Studio, Desktop
// or Canvas); Density from fid-polish's STUDIO_DENSITIES; Material 'Rex material' is macOS Electron vibrancy, disabled
// 'macOS app only' elsewhere; Reduce motion is System (default) / On / Off. Faults: a control with nothing behind it;
// Rex material offered where it can't work.
afterEach(cleanup);

it("shows Layout with Default view and Density, and Text size only where the host has it", () => {
  render(<AppearanceLayout view={{ value: "studio", onChange: vi.fn() }} density={{ value: "compact", onChange: vi.fn() }} />);
  const layout = screen.getByRole("region", { name: "Layout" });
  expect(layout.textContent).toContain("Studio, Desktop, or Canvas.");
  expect(within(layout).getByRole("combobox", { name: "Default view" }).textContent).toContain("Studio");
  expect(within(layout).getByRole("combobox", { name: "Density" }).textContent).toContain("Compact");
  expect(within(layout).queryByRole("combobox", { name: "Text size" })).toBeNull();
  cleanup();
  render(<AppearanceLayout view={{ value: "canvas", onChange: vi.fn() }} density={{ value: "spacious", onChange: vi.fn() }}
    textSize={{ value: 13, options: [12, 13, 14], onChange: vi.fn() }} />);
  expect(screen.getByRole("combobox", { name: "Text size" }).textContent).toContain("13 px");
});

it("offers Rex material only on the macOS app", () => {
  const onChange = vi.fn();
  render(<AppearanceMaterial state={{ supported: true, enabled: true }} onChange={onChange} />);
  const material = screen.getByRole("region", { name: "Material" });
  expect(material.textContent).toContain("Translucent sidebar (macOS Electron only).");
  const toggle = within(material).getByRole("switch", { name: "Rex material" });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  toggle.click();
  expect(onChange).toHaveBeenCalledWith(false);
  cleanup();
  render(<AppearanceMaterial state={{ supported: false, enabled: false }} />);
  expect(screen.getByRole("switch", { name: "Rex material" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByText("macOS app only")).toBeTruthy();
});

it("sets Reduce motion to System, On or Off", () => {
  render(<AppearanceMotion value="system" onChange={vi.fn()} />);
  const motion = screen.getByRole("region", { name: "Motion" });
  expect(motion.textContent).toContain("Panels open instantly; dialogs skip the fade.");
  expect(within(motion).getByRole("combobox", { name: "Reduce motion" }).textContent).toContain("System");
});
