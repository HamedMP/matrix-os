// @vitest-environment jsdom
// Outcome: every Figma 03 primitive variant renders and is reachable by assistive tech.
// Faults detected: a variant with no accessible name, the wrong tone/state attribute, a switch that
// does not toggle, page tabs without keyboard navigation, shortcuts shown with the wrong platform glyphs.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Plus } from "lucide-react";
import {
  AGENT_MARKS, AgentMark, formatShortcut, studioShortcut, IconButton, Kbd, MachineChip, PageTabs, Pill, PILL_TONES, SidebarSearch, Status,
  StatusItem, STUDIO_STATUS_ICONS, Switch, type StudioStatusKind,
} from "@matrix-os/ui/studio";
import { Button } from "../../packages/ui/src/Button";
import { Input } from "../../packages/ui/src/Input";

afterEach(cleanup);

describe("Studio primitives", () => {
  it("Status: every variant has an accessible name", () => {
    for (const status of Object.keys(STUDIO_STATUS_ICONS) as StudioStatusKind[]) {
      render(<Status status={status} />);
    }
    for (const name of ["Working", "Needs you", "Done", "Failed", "Idle", "Offline", "No status"]) {
      expect(screen.getByRole("img", { name })).toBeInTheDocument();
    }
  });

  it("Status: marks stale dots for the liveness rule", () => {
    render(<Status status="done" stale />);
    expect(screen.getByRole("img", { name: "Done" })).toHaveAttribute("data-stale", "true");
  });

  it("Pill: renders every Figma tone", () => {
    for (const tone of PILL_TONES) render(<Pill tone={tone}>{tone}</Pill>);
    for (const tone of PILL_TONES) expect(screen.getByText(tone)).toHaveAttribute("data-tone", tone);
  });

  it("Kbd: shows mac glyphs on macOS and words elsewhere", () => {
    expect(formatShortcut("Mod+Shift+T", true)).toBe("⌘⇧T");
    expect(formatShortcut("Mod+Shift+T", false)).toBe("Ctrl+Shift+T");
    render(<Kbd shortcut="Mod+K" mac />);
    expect(screen.getByText("⌘K").tagName).toBe("KBD");
  });

  it("Button: Studio tone renders every Figma variant and size", () => {
    for (const variant of ["primary", "secondary", "outline", "ghost", "destructive"] as const) {
      for (const size of ["sm", "md"] as const) render(<Button tone="studio" variant={variant} size={size}>{`${variant}-${size}`}</Button>);
    }
    const sm = screen.getByRole("button", { name: "outline-sm" });
    expect(sm).toHaveClass("st-btn");
    expect(sm).toHaveAttribute("data-variant", "outline");
    expect(sm).toHaveAttribute("data-size", "sm");
    expect(sm.getAttribute("style") ?? "").not.toContain("background");
  });

  it("Button: default tone is unchanged when the Studio tone is not requested", () => {
    render(<Button>Old</Button>);
    expect(screen.getByRole("button", { name: "Old" })).not.toHaveClass("st-btn");
  });

  it("Input: Studio tone exposes label, error and disabled states", () => {
    render(<Input tone="studio" label="Name" error="Required" />);
    const input = screen.getByLabelText("Name");
    expect(input).toHaveClass("st-input");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("Required");
  });

  it("IconButton: requires a name and reflects the active state", () => {
    const onClick = vi.fn();
    render(<IconButton icon={Plus} label="New" active onClick={onClick} />);
    const button = screen.getByRole("button", { name: "New" });
    expect(button).toHaveAttribute("data-state", "active");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("Switch: toggles through onCheckedChange", () => {
    const onChange = vi.fn();
    render(<Switch checked={false} onCheckedChange={onChange} label="Sounds" />);
    const toggle = screen.getByRole("switch", { name: "Sounds" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("PageTabs: arrow keys move the selection", () => {
    const onChange = vi.fn();
    render(<PageTabs label="Project" value="overview" onChange={onChange} items={[{ id: "overview", label: "Overview" }, { id: "board", label: "Board" }]} />);
    expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
    fireEvent.keyDown(screen.getByRole("tablist", { name: "Project" }), { key: "ArrowRight" });
    expect(onChange).toHaveBeenCalledWith("board");
    expect(document.activeElement).toHaveAccessibleName("Board");
  });

  it("AgentMark: every harness is a named Figma tile (logo, letter or artwork)", () => {
    for (const agent of AGENT_MARKS) render(<AgentMark agent={agent} />);
    for (const name of ["Claude", "Codex", "OpenCode", "Pi", "Hermes", "Matrix", "Shell", "Antigravity"]) {
      expect(screen.getByRole("img", { name })).toBeInTheDocument();
    }
  });

  it("MachineChip: names the computer and its connection", () => {
    for (const connection of ["connected", "reconnecting", "offline"] as const) {
      render(<MachineChip name={`Main ${connection}`} kind="matrix" connection={connection} />);
    }
    expect(screen.getByLabelText("Main offline, offline")).toBeInTheDocument();
    expect(screen.getByTitle("Main reconnecting · reconnecting")).toHaveAttribute("data-state", "reconnecting");
  });

  it("StatusItem: is a button only when it has an action", () => {
    const onClick = vi.fn();
    render(<StatusItem tone="warn" onClick={onClick} label="Fleet health">1 reconnecting</StatusItem>);
    render(<StatusItem tone="ok">main</StatusItem>);
    fireEvent.click(screen.getByRole("button", { name: "Fleet health" }));
    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.getByText("main").closest("button")).toBeNull();
  });

  it("SidebarSearch: hides the shortcut once the user typed", () => {
    const onChange = vi.fn();
    const { rerender } = render(<SidebarSearch value="" onChange={onChange} />);
    // The hint is the palette key Studio binds here (Ctrl+Shift+K off macOS, t14m).
    const hint = formatShortcut(studioShortcut("studio.palette"));
    expect(screen.getByText(hint)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "fix" } });
    expect(onChange).toHaveBeenCalledWith("fix");
    rerender(<SidebarSearch value="fix" onChange={onChange} />);
    expect(screen.queryByText(hint)).toBeNull();
  });
});
