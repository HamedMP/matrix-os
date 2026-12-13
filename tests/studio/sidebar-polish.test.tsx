// @vitest-environment jsdom
import React from "react";
import { readFileSync } from "node:fs";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STUDIO_PANE_SPLIT } from "@matrix-os/contracts/studio";
import { DEFAULT_SIDEBAR_CONFIG } from "../../packages/ui/src/studio/model/sidebar-config";
import { buildStudioSidebarV1, STUDIO_SIDEBAR_ALL } from "../../packages/ui/src/studio/model/sidebar-v1";
import { StudioSidebar } from "../../packages/ui/src/studio/shell/StudioSidebar";

// UX polish 01 (Figma V1 R2.1 3727:11929, 4.6 3717:2485). User outcome: the V1 sidebar reads as one
// even grid that never jumps under the pointer, selection stays visible, and the split is quick to
// restore. Faults caught: hover actions reserving width so names truncate early, a pinned scope that
// only shows its pin on hover, hovered selection looking deselected, a selected tab that looks like
// a hovered row, uneven section header heights, faint focus rings, and a split that can't be reset.

afterEach(cleanup);

const css = (path: string) => readFileSync(`packages/ui/src/studio/${path}`, "utf8");
const shellCss = css("shell/shell.css");
const projectsCss = css("shell/sidebar-projects.css");
/** The declarations of the last rule whose selector list matches exactly. */
function rule(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matches = [...source.matchAll(new RegExp(`(?:^|\\n|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, "g"))];
  return matches.at(-1)?.[1] ?? "";
}

function renderSidebar(options: { pinned?: boolean; split?: number; onSplitChange?: (split: number) => void } = {}) {
  const space = { id: "release", name: "Release", pinned: options.pinned ?? false };
  const local = { id: "local", label: "Laptop", kind: "local", connection: "connected", projects: [] } as const;
  const sources = { ownerSpaces: { spaces: [space] }, computers: [{ ...local, terminals: [], spaces: [space] }], now: 0 };
  const model = buildStudioSidebarV1(DEFAULT_SIDEBAR_CONFIG, sources, STUDIO_SIDEBAR_ALL);
  render(<StudioSidebar
    computers={[local]} rows={model.rows} signedIn selection="all" onSelect={vi.fn()} onOpen={vi.fn()}
    search="" onSearch={vi.fn()} onToggle={vi.fn()} split={options.split ?? 0.3} onSplitChange={options.onSplitChange}
    v1={{ model, selection: STUDIO_SIDEBAR_ALL, onSelect: vi.fn(), onPinScope: vi.fn() }} onOpenScope={vi.fn()}
  />);
  return within(screen.getByRole("region", { name: "Sidebar scopes" }));
}

describe("V1 sidebar polish", () => {
  it("restores the default split when the handle is double-clicked", () => {
    const onSplitChange = vi.fn();
    renderSidebar({ split: 0.24, onSplitChange });
    fireEvent.doubleClick(screen.getByRole("separator", { name: "Resize scopes pane" }));
    expect(onSplitChange).toHaveBeenCalledExactlyOnceWith(STUDIO_PANE_SPLIT.default);
  });

  it("shows a pinned scope's pin inside the row at rest, not only in the hover actions", () => {
    const scopes = renderSidebar({ pinned: true });
    const pinnedSection = within(scopes.getByRole("region", { name: "Pinned" }));
    const row = pinnedSection.getByRole("button", { name: "Release" });
    expect(row.querySelector("[data-pin-mark]")).not.toBeNull();
  });

  it("does not show a pin mark on a scope that isn't pinned", () => {
    const scopes = renderSidebar();
    fireEvent.click(scopes.getByRole("button", { name: "Expand Laptop" }));
    expect(scopes.getByRole("button", { name: "Release" }).querySelector("[data-pin-mark]")).toBeNull();
  });

  it("overlays row actions instead of reserving width beside the name", () => {
    const actions = rule(shellCss, ".st-v1-scope-actions");
    expect(actions).toMatch(/position:\s*absolute/);
    expect(actions).toMatch(/background-color:\s*inherit/);
    expect(shellCss).toMatch(/\.st-v1-scope-wrap:not\(:hover\):not\(:has\(:focus-visible\)\)\s+\.st-v1-scope-actions\s*\{[^}]*visibility:\s*hidden/);
  });

  it("paints hover on the whole scope row and keeps selection visible while hovered", () => {
    expect(rule(shellCss, ".st-v1-scope-wrap:hover")).toMatch(/background(-color)?:\s*var\(--studio-sidebar-hover\)/);
    expect(rule(shellCss, ".st-v1-scope-wrap[data-selected=\"true\"], .st-v1-scope-wrap[data-selected=\"true\"]:hover"))
      .toMatch(/background(-color)?:\s*var\(--studio-sidebar-selected\)/);
    expect(rule(shellCss, ".st-v1-scope-wrap .st-row.st-v1-scope:hover")).toMatch(/background(-color)?:\s*transparent/);
  });

  it("gives the selected tab the selected colour, not the row hover colour", () => {
    expect(rule(shellCss, ".st-tab[data-selected=\"true\"]")).toMatch(/background:\s*var\(--studio-sidebar-selected\)/);
  });

  it("keeps every V1 section header at Figma's 32px", () => {
    expect(projectsCss).not.toMatch(/height:\s*40px/);
    expect(rule(shellCss, ".st-sidebar-v1 .st-section-header[data-section=\"agents\"]")).toMatch(/flex:\s*0 0 32px/);
  });

  // Figma 3030:163: one focus treatment for every Studio surface, a 1px ring on keyboard focus only.
  it("uses the design system's 1px focus-visible ring on V1 sidebar controls", () => {
    for (const selector of [
      ".st-row:focus-visible",
      ".st-sidebar-v1 .st-pane-divider:focus-visible",
      ".st-v1-section-header > button:first-child:focus-visible",
      "button.st-v1-disclosure:focus-visible",
    ]) {
      const body = rule(shellCss, selector);
      expect(body, selector).toMatch(/\b1px\b/);
      expect(body, selector).toMatch(/--studio-focus-color/);
    }
  });

  // emil-ui-polish: counts don't jiggle, buttons press to 0.97, the tab close has a 24px target, one z scale.
  it("keeps counts steady, presses buttons to 0.97, gives the tab close a 24px target and uses the z scale", () => {
    expect(rule(shellCss, ".st-row-meta")).toMatch(/tabular-nums/);
    expect(rule(shellCss, ".st-statusbar")).toMatch(/tabular-nums/);
    const studioCss = readFileSync("packages/ui/src/studio/studio.css", "utf8");
    expect(rule(studioCss, ".st-btn:active:not(:disabled)")).toMatch(/scale\(0\.97\)/);
    expect(rule(shellCss, ".st-tab-close::after")).toMatch(/inset:\s*-4px/);
    expect(shellCss + studioCss).not.toMatch(/z-index:\s*\d{3,}/);
  });

  it("eases chevron turns with the shared motion token and turns them off for reduced motion", () => {
    expect(rule(shellCss, ".st-row .st-row-chevron")).toMatch(/transition:\s*transform var\(--studio-motion-status\) var\(--studio-motion-easing\)/);
    expect(rule(shellCss, ".st-v1-chevron")).toMatch(/transition:\s*transform var\(--studio-motion-status\) var\(--studio-motion-easing\)/);
    expect(projectsCss).not.toMatch(/150ms ease-out/);
  });
});
