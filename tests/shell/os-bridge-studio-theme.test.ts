import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { injectBridgeIntoAppHtml } from "../../shell/src/components/app-viewer-helpers.js";

function renderBridge(theme: "light" | "dark" | null) {
  const dataset: Record<string, string> = {};
  const parent = {};
  const style = { textContent: "" };
  const addEventListener = vi.fn<(kind: string, handler: (event: unknown) => void) => void>();
  const html = injectBridgeIntoAppHtml("<!doctype html><html><head></head><body></body></html>", "todo", {}, "/apps/todo/", "flat", null, theme ? { theme } : null);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  if (!script) throw new Error("Missing app bridge in srcdoc");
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

  it("starts classic with no markers and can enter Studio later", () => {
    const app = renderBridge(null);
    expect(app.dataset).not.toHaveProperty("studioV2");
    app.sendThemeUpdate({ studio: { theme: "light" } });
    expect(app.dataset).toMatchObject({ studioV2: "", studioTheme: "light" });
  });

  it("keeps its markers when an update has an invalid mode or comes from another window", () => {
    const app = renderBridge("dark");

    app.sendThemeUpdate({ studio: { theme: "system" } });
    app.sendThemeUpdate({ studio: null }, {});

    expect(app.dataset).toMatchObject({ studioV2: "", studioTheme: "dark" });
  });
});
