import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { buildBridgeScript } from "../../shell/src/lib/os-bridge.js";

function renderBridge(theme: "light" | "dark") {
  const dataset: Record<string, string> = {};
  const parent = {};
  const style = { textContent: "" };
  const addEventListener = vi.fn<(kind: string, handler: (event: unknown) => void) => void>();
  const script = buildBridgeScript("docs", undefined, undefined, null, {}, undefined, { theme });
  runInNewContext(script, {
    window: { addEventListener, parent },
    document: { documentElement: { dataset }, createElement: () => style, head: { appendChild: vi.fn() } },
    parent,
  });
  const onMessage = addEventListener.mock.calls.find(([kind]) => kind === "message")![1];
  return {
    dataset,
    style,
    sendThemeUpdate(update: object, source = parent) {
      onMessage({ source, data: { type: "os:theme-update", payload: { "--matrix-bg": "#131313" }, ...update } });
    },
  };
}

describe("hosted Studio app appearance", () => {
  it("sets its markers before display, updates them live, and clears them when leaving Studio", () => {
    const app = renderBridge("dark");
    expect(app.dataset).toMatchObject({ studioV2: "", studioTheme: "dark" });

    app.sendThemeUpdate({ studio: { theme: "light" } });
    expect(app.dataset).toMatchObject({ studioV2: "", studioTheme: "light" });
    expect(app.style.textContent).toContain("--matrix-bg: #131313");

    app.sendThemeUpdate({ design: "flat" });
    expect(app.dataset.studioTheme).toBe("light");

    app.sendThemeUpdate({ studio: null });
    expect(app.dataset).not.toHaveProperty("studioV2");
    expect(app.dataset).not.toHaveProperty("studioTheme");
  });

  it("keeps its markers when an update has an invalid mode or comes from another window", () => {
    const app = renderBridge("dark");

    app.sendThemeUpdate({ studio: { theme: "system" } });
    app.sendThemeUpdate({ studio: null }, {});

    expect(app.dataset).toMatchObject({ studioV2: "", studioTheme: "dark" });
  });
});
