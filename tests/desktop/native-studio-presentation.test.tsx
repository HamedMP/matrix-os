// @vitest-environment jsdom
// Renderer side of the native app theme transport (Studio v2 D41): each live
// app embed receives the painted Matrix palette and, only while a Studio view
// shows, the Studio mode markers.
import React, { useRef } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "../../desktop/src/renderer/src/lib/operator";
import { useAppearance } from "../../desktop/src/renderer/src/stores/appearance";
import {
  readNativeStudioPresentation,
  useNativeStudioPresentation,
} from "../../desktop/src/renderer/src/features/studio/use-native-studio-presentation";

vi.mock("../../desktop/src/renderer/src/lib/operator", () => ({
  invoke: vi.fn(async () => ({ ok: true })),
  onEvent: vi.fn(() => () => undefined),
}));

const root = document.documentElement;

function paintDesktop(mode: "light" | "dark") {
  root.setAttribute("data-theme", mode);
  root.style.setProperty("--bg-app", mode === "dark" ? "#111111" : "#fafafa");
  root.style.setProperty("--text-primary", mode === "dark" ? "#eeeeee" : "#111111");
  root.style.setProperty("--accent", "#3366ff");
}

function paintStudioTokens() {
  root.style.setProperty("--studio-surface-base", "#0c0c0c");
  root.style.setProperty("--studio-text-primary", "#f0f0f0");
  root.style.setProperty("--studio-action-primary", "#e5e5e5");
}

function Probe({ embedId, enabled = true, revision = 1 }: { embedId: string | null; enabled?: boolean; revision?: number }) {
  const ref = useRef<string | null>(embedId);
  ref.current = embedId;
  useNativeStudioPresentation(ref, revision, enabled);
  return null;
}

function presentationCalls() {
  return vi.mocked(invoke).mock.calls.filter(([channel]) => channel === "embed:set-presentation");
}

function lastPresentation() {
  const calls = presentationCalls();
  return calls[calls.length - 1]?.[1] as { embedId: string; presentation: { studio: unknown; variables: Record<string, string> } };
}

beforeEach(() => {
  vi.mocked(invoke).mockClear();
  useAppearance.setState({ resolvedMode: "dark" });
  paintDesktop("dark");
});

afterEach(() => {
  cleanup();
  root.removeAttribute("style");
  root.removeAttribute("data-theme");
  root.removeAttribute("data-studio-v2");
  root.removeAttribute("data-studio-theme");
  root.removeAttribute("data-studio-active");
});

describe("readNativeStudioPresentation", () => {
  it("projects the painted Desktop palette onto the Matrix app variables outside Studio", () => {
    const presentation = readNativeStudioPresentation(root, "dark");
    expect(presentation.studio).toBeNull();
    expect(presentation.variables).toMatchObject({
      "--matrix-bg": "#111111",
      "--matrix-fg": "#eeeeee",
      "--matrix-primary": "#3366ff",
      "--matrix-color-scheme": "dark",
    });
    for (const [name, value] of Object.entries(presentation.variables)) {
      expect(name).toMatch(/^--matrix-[a-z0-9-]{1,48}$/);
      expect(value.length).toBeGreaterThan(0);
    }
  });

  it("takes the Studio tokens and Studio mode while a Studio view shows", () => {
    root.setAttribute("data-studio-v2", "");
    root.setAttribute("data-studio-theme", "dark");
    root.setAttribute("data-studio-active", "");
    paintStudioTokens();
    const presentation = readNativeStudioPresentation(root, "light");
    expect(presentation.studio).toEqual({ theme: "dark" });
    expect(presentation.variables).toMatchObject({
      "--matrix-bg": "#0c0c0c",
      "--matrix-fg": "#f0f0f0",
      "--matrix-primary": "#e5e5e5",
      "--matrix-color-scheme": "dark",
    });
  });

  it("falls back to the resolved Appearance mode when Studio has not painted its mode", () => {
    root.setAttribute("data-studio-active", "");
    expect(readNativeStudioPresentation(root, "light").studio).toEqual({ theme: "light" });
  });

  it("does not let the feature flag alone mark an ordinary surface as Studio", () => {
    root.setAttribute("data-studio-v2", "");
    root.setAttribute("data-studio-theme", "dark");
    expect(readNativeStudioPresentation(root, "dark").studio).toBeNull();
  });
});

describe("useNativeStudioPresentation", () => {
  it("sends the presentation for the live embed on mount", () => {
    render(<Probe embedId="embed-1" />);
    expect(lastPresentation()).toEqual({
      embedId: "embed-1",
      presentation: { studio: null, variables: expect.objectContaining({ "--matrix-bg": "#111111", "--matrix-color-scheme": "dark" }) },
    });
  });

  // WS-15's applied palette is the source once Appearance hydrates; it also updates on a same-mode
  // theme or accent change, which the root's data-theme alone would miss.
  it("sends WS-15's applied palette and re-sends on a same-mode palette change", async () => {
    const applied = (bg: string) => ({ mode: "dark" as const, variables: { "--matrix-bg": bg, "--matrix-fg": "#f0f0f0", "--matrix-color-scheme": "dark" } });
    useAppearance.setState({ appliedTheme: applied("#202020") });
    try {
      render(<Probe embedId="embed-1" />);
      expect(lastPresentation().presentation.variables).toMatchObject({ "--matrix-bg": "#202020", "--matrix-fg": "#f0f0f0" });
      await act(async () => { useAppearance.setState({ appliedTheme: applied("#303030") }); });
      expect(lastPresentation().presentation.variables).toMatchObject({ "--matrix-bg": "#303030", "--matrix-color-scheme": "dark" });
    } finally {
      useAppearance.setState({ appliedTheme: null });
    }
  });

  it("sends nothing while disabled or before the embed opens", () => {
    render(<><Probe embedId="embed-1" enabled={false} /><Probe embedId={null} /></>);
    expect(presentationCalls()).toHaveLength(0);
  });

  it("re-sends when Settings → Appearance changes the resolved mode", async () => {
    render(<Probe embedId="embed-1" />);
    await act(async () => {
      paintDesktop("light");
      useAppearance.setState({ resolvedMode: "light" });
    });
    expect(lastPresentation().presentation.variables).toMatchObject({ "--matrix-bg": "#fafafa", "--matrix-color-scheme": "light" });
  });

  it("re-sends when a Studio view mounts and clears the markers when it unmounts", async () => {
    render(<Probe embedId="embed-1" />);
    await act(async () => {
      paintStudioTokens();
      root.setAttribute("data-studio-v2", "");
      root.setAttribute("data-studio-theme", "dark");
      root.setAttribute("data-studio-active", "");
    });
    expect(lastPresentation().presentation.studio).toEqual({ theme: "dark" });
    expect(lastPresentation().presentation.variables["--matrix-bg"]).toBe("#0c0c0c");
    await act(async () => { root.removeAttribute("data-studio-active"); });
    expect(lastPresentation().presentation.studio).toBeNull();
    expect(lastPresentation().presentation.variables["--matrix-bg"]).toBe("#111111");
  });

  it("does not repeat an unchanged presentation", async () => {
    render(<Probe embedId="embed-1" />);
    await act(async () => { root.setAttribute("data-theme", "dark"); });
    expect(presentationCalls()).toHaveLength(1);
  });

  it("sends again for a newly opened embed", () => {
    const { rerender } = render(<Probe embedId="embed-1" revision={1} />);
    rerender(<Probe embedId="embed-2" revision={2} />);
    expect(lastPresentation().embedId).toBe("embed-2");
  });
});
