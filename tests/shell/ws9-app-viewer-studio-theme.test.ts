// @vitest-environment jsdom
import React from "react";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppViewer } from "@/components/AppViewer";
import {
  APP_VIEWER_THEME_ATTRIBUTES,
  readAppViewerTheme,
} from "../../shell/src/components/desktop/app-viewer-studio-theme";

/**
 * D41 (interfaces.md, WS-3 answer in requests/ws9-ws3-ws2-d41-web-app-viewer-theme.md): while a
 * Studio view is mounted (`data-studio-active` on <html>), the Web app viewer sends Studio colors
 * as the app's `--matrix-*` properties plus a `studio` marker; leaving Studio sends `studio: null`
 * and the Appearance theme palette again. Appearance changes must reach open apps live.
 */
vi.mock("@/hooks/useFileWatcher", () => ({ useFileWatcher: () => undefined }));
vi.mock("@/lib/collaboration-organization-state", () => ({ useCollaborationOrganization: () => ({ status: "none" }) }));
vi.mock("@/hooks/useSocket", () => ({ useSocket: () => ({ send: vi.fn(), subscribe: () => () => undefined }) }));
vi.mock("@/lib/app-session", () => ({ openAppSession: vi.fn(async () => undefined) }));
vi.mock("@/lib/posthog-client", () => ({ capturePostHogEvent: vi.fn() }));

const root = document.documentElement;

function paint(vars: Record<string, string>): void {
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
}

afterEach(() => {
  root.removeAttribute("style");
  for (const name of ["data-studio-active", "data-studio-v2", "data-studio-theme", "data-theme", "data-theme-style"]) {
    root.removeAttribute(name);
  }
});

describe("Web app viewer Studio theme (D41)", () => {
  it("sends the Appearance palette and no Studio marker outside Studio, even with the feature on", () => {
    paint({ "--background": "#f3f2f2", "--foreground": "#242323", "--studio-surface-base": "#ffffff" });
    root.setAttribute("data-studio-v2", "");
    const theme = readAppViewerTheme(root);
    expect(theme.studio).toBeNull();
    expect(theme.vars["--matrix-bg"]).toBe("#f3f2f2");
    expect(theme.vars["--matrix-fg"]).toBe("#242323");
  });

  it("maps Studio colors onto the app's --matrix-* properties while Studio is active", () => {
    paint({
      "--background": "#f3f2f2",
      "--foreground": "#242323",
      "--studio-surface-base": "#0c0c0c",
      "--studio-surface-raised": "#1a1a1a",
      "--studio-surface-sunken": "#050505",
      "--studio-text-primary": "#f0f0f0",
      "--studio-text-muted": "#a1a1a1",
      "--studio-border-default": "#ffffff14",
      "--studio-action-primary": "#fafafa",
      "--studio-action-primary-fg": "#0a0a0a",
      "--studio-brand-accent": "#7c5cff",
    });
    root.setAttribute("data-studio-active", "");
    root.setAttribute("data-studio-theme", "dark");
    const theme = readAppViewerTheme(root);
    expect(theme.studio).toEqual({ theme: "dark" });
    expect(theme.vars).toMatchObject({
      "--matrix-bg": "#0c0c0c",
      "--matrix-fg": "#f0f0f0",
      "--matrix-card": "#1a1a1a",
      "--matrix-card-bg": "#1a1a1a",
      "--matrix-card-fg": "#f0f0f0",
      "--matrix-border": "#ffffff14",
      "--matrix-muted": "#050505",
      "--matrix-muted-fg": "#a1a1a1",
      "--matrix-primary": "#fafafa",
      "--matrix-primary-fg": "#0a0a0a",
      "--matrix-accent": "#7c5cff",
      "--matrix-color-scheme": "dark",
    });
  });

  it("falls back to the painted data-theme, and keeps Appearance colors for unset Studio tokens", () => {
    paint({ "--background": "#ffffff", "--foreground": "#111111" });
    root.setAttribute("data-studio-active", "");
    root.setAttribute("data-theme", "light");
    const theme = readAppViewerTheme(root);
    expect(theme.studio).toEqual({ theme: "light" });
    expect(theme.vars["--matrix-bg"]).toBe("#ffffff");
    expect(theme.vars["--matrix-color-scheme"]).toBe("light");
  });

  it("ignores an unknown theme value instead of forwarding it", () => {
    root.setAttribute("data-studio-active", "");
    root.setAttribute("data-studio-theme", "x;}body{display:none");
    expect(readAppViewerTheme(root).studio).toEqual({ theme: "light" });
  });

  it("posts the Studio marker to an open app when Studio opens, and explicit null when it closes", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html><head></head><body>App</body></html>")));
    try {
      render(React.createElement(AppViewer, { path: "apps/notes" }));
      const iframe = await waitFor(() => {
        const element = document.querySelector("iframe");
        if (!element?.contentWindow) throw new Error("no app frame yet");
        return element;
      });
      const posted = vi.spyOn(iframe.contentWindow!, "postMessage");

      paint({ "--studio-surface-base": "#0c0c0c", "--studio-text-primary": "#f0f0f0" });
      root.setAttribute("data-studio-theme", "dark");
      root.setAttribute("data-studio-active", "");
      await waitFor(() => expect(posted).toHaveBeenLastCalledWith(expect.objectContaining({
        type: "os:theme-update",
        studio: { theme: "dark" },
        payload: expect.objectContaining({ "--matrix-bg": "#0c0c0c", "--matrix-fg": "#f0f0f0" }),
      }), "*"));

      root.setAttribute("data-studio-theme", "light");
      await waitFor(() => expect(posted).toHaveBeenLastCalledWith(expect.objectContaining({ studio: { theme: "light" } }), "*"));

      root.removeAttribute("data-studio-active");
      await waitFor(() => expect(posted).toHaveBeenLastCalledWith(expect.objectContaining({ type: "os:theme-update", studio: null }), "*"));
    } finally {
      cleanup();
      vi.unstubAllGlobals();
    }
  });

  it("observes every attribute that changes the Studio presentation or Appearance", () => {
    expect(APP_VIEWER_THEME_ATTRIBUTES).toEqual(expect.arrayContaining([
      "style", "class", "data-theme-style", "data-theme", "data-studio-active", "data-studio-theme",
    ]));
  });
});
