import { describe, expect, it } from "vitest";
import type { RightPanelDefinition } from "@/platform/feature";
import { badgeText, panelWidth, resolvePanel, stripPanels } from "./right-panels";

const panel = (id: string, extra: Partial<RightPanelDefinition> = {}): RightPanelDefinition => ({ id, title: id, component: () => null, ...extra });

describe("right panel strip (3b.14)", () => {
  const registered = [
    panel("chat.history"),
    panel("verify.tests"),
    panel("chat.changes"),
    panel("verify.search"),
    panel("files"),
    panel("preview"),
  ];

  it("lists Files, Changes, Search, Preview, then Tests & CI, whatever order features register in", () => {
    expect(stripPanels(registered).map((entry) => entry.id)).toEqual(["files", "chat.changes", "verify.search", "preview", "verify.tests"]);
  });

  it("keeps panels without an icon or order (Chat history) out of the strip", () => {
    expect(stripPanels(registered).some((entry) => entry.id === "chat.history")).toBe(false);
    expect(stripPanels([panel("x", { order: 50 })])).toEqual([]);
    expect(stripPanels([panel("files", { strip: false })])).toEqual([]);
  });

  it("lets a feature place its own panel with an icon and order", () => {
    const mine = panel("mine", { icon: () => null, order: 35 });
    expect(stripPanels([...registered, mine]).map((entry) => entry.id)).toEqual(["files", "chat.changes", "verify.search", "mine", "preview", "verify.tests"]);
  });

  it("puts the Agent browser between Preview and Tests & CI", () => {
    expect(stripPanels([...registered, panel("browser-use.agent")]).map((entry) => entry.id)).toEqual(["files", "chat.changes", "verify.search", "preview", "browser-use.agent", "verify.tests"]);
  });

  it("shows source control's Changes instead of the chat's once it registers", () => {
    expect(stripPanels([...registered, panel("source-control")]).map((entry) => entry.id)).toEqual(["files", "source-control", "verify.search", "preview", "verify.tests"]);
  });

  it("opens on Files by default and for a stale saved id; an exact id wins", () => {
    expect(resolvePanel(registered, "default")?.id).toBe("files");
    expect(resolvePanel(registered, "gone.panel")?.id).toBe("files");
    expect(resolvePanel(registered, "chat.history")?.id).toBe("chat.history");
    expect(resolvePanel(registered, null)).toBeNull();
    expect(resolvePanel([], "files")).toBeNull();
  });

  it("sizes the panel as Figma does per tab, bounded", () => {
    expect(panelWidth(panel("verify.search"))).toBe(340);
    expect(panelWidth(panel("verify.tests"))).toBe(400);
    expect(panelWidth(panel("preview", { width: 480 }))).toBe(480);
    expect(panelWidth(panel("huge", { width: 5000 }))).toBe(640);
  });

  it("caps the badge at 9+", () => {
    expect(badgeText(3)).toBe("3");
    expect(badgeText(12)).toBe("9+");
  });
});
