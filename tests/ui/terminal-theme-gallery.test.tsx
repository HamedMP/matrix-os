// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TERMINAL_APPEARANCE } from "@matrix-os/contracts/terminal-appearance";
import type { TerminalTheme } from "@matrix-os/contracts/terminal-themes";
import { BUILTIN_TERMINAL_THEMES } from "@matrix-os/terminal-themes";
import {
  filterGallery,
  selectThemePatch,
  TerminalThemeGallery,
  ThemeSourceGroup,
  useTerminalAppearance,
} from "../../packages/ui/src/terminal-appearance";

afterEach(cleanup);

const plugin: TerminalTheme = { ...BUILTIN_TERMINAL_THEMES[1]!, id: "synthwave", name: "Synthwave", source: "plugin" };
const imported: TerminalTheme = { ...BUILTIN_TERMINAL_THEMES[1]!, id: "catppuccin-mocha", name: "Catppuccin Mocha", source: "imported" };
const themes = [...BUILTIN_TERMINAL_THEMES.slice(0, 6), plugin, imported];

describe("TerminalThemeGallery", () => {
  it("tabs filter All/Light/Dark/Plugins", () => {
    expect(filterGallery(themes, "all")).toHaveLength(8);
    expect(filterGallery(themes, "light").map((t) => t.id)).toEqual(["matrix-light", "paper"]);
    expect(filterGallery(themes, "plugins").map((t) => t.id)).toEqual(["synthwave"]);
    render(<TerminalThemeGallery themes={themes} selectedId="matrix-night" onSelect={() => undefined} />);
    fireEvent.click(screen.getByRole("tab", { name: "Light" }));
    expect(screen.getAllByRole("option")).toHaveLength(2);
  });

  it("source badges Plugin/Imported; built-ins carry none", () => {
    render(<TerminalThemeGallery themes={themes} selectedId="matrix-night" onSelect={() => undefined} />);
    expect(screen.getByRole("option", { name: /Synthwave/ }).textContent).toContain("Plugin");
    expect(screen.getByRole("option", { name: /Catppuccin Mocha/ }).textContent).toContain("Imported");
    expect(screen.getByRole("option", { name: /^Paper/ }).textContent).not.toMatch(/Plugin|Imported/);
  });

  it("hover previews only the preview pane; select applies", () => {
    const onSelect = vi.fn();
    render(<TerminalThemeGallery themes={themes} selectedId="matrix-night" onSelect={onSelect} />);
    expect(screen.getByText("Live preview · Matrix Night")).toBeTruthy();
    fireEvent.pointerEnter(screen.getByRole("option", { name: /^Paper/ }));
    expect(screen.getByText("Live preview · Paper")).toBeTruthy();
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.pointerLeave(screen.getByRole("option", { name: /^Paper/ }));
    expect(screen.getByText("Live preview · Matrix Night")).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: /^Paper/ }));
    expect(onSelect).toHaveBeenCalledWith("paper");
  });

  it("cards are keyboard-navigable and announce name, base and selection", () => {
    render(<TerminalThemeGallery themes={themes} selectedId="matrix-night" onSelect={() => undefined} />);
    expect(screen.getByRole("option", { name: "Matrix Night, dark, selected" })).toBeTruthy();
    const first = screen.getByRole("option", { name: "Matrix Light, light" });
    first.focus();
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("option", { name: "Matrix Night, dark, selected" }));
  });

  it("ArrowDown and ArrowUp move one rendered row, however many columns fit", () => {
    render(<TerminalThemeGallery themes={themes} selectedId="matrix-night" onSelect={() => undefined} />);
    const cards = screen.getAllByRole("option");
    // The narrow footer panel fits two columns.
    cards.forEach((card, index) => Object.defineProperty(card, "offsetTop", { configurable: true, value: Math.floor(index / 2) * 120 }));
    cards[0]!.focus();
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(cards[2]);
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(cards[4]);
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(cards[2]);
  });

  it('"Get more" is hidden until the plugin gallery is available', () => {
    render(<TerminalThemeGallery themes={themes} selectedId="matrix-night" onSelect={() => undefined} />);
    expect(screen.queryByText("Get more")).toBeNull();
  });
});

describe("theme source and selection", () => {
  it("follow mode sets the look of the card's base; pinned sets the pin", () => {
    expect(selectThemePatch(DEFAULT_TERMINAL_APPEARANCE, BUILTIN_TERMINAL_THEMES.find((t) => t.id === "paper")!)).toEqual({ lightThemeId: "paper" });
    expect(selectThemePatch(DEFAULT_TERMINAL_APPEARANCE, BUILTIN_TERMINAL_THEMES.find((t) => t.id === "forest")!)).toEqual({ darkThemeId: "forest" });
    expect(selectThemePatch({ ...DEFAULT_TERMINAL_APPEARANCE, themeSource: "pinned" }, BUILTIN_TERMINAL_THEMES[0]!)).toEqual({ pinnedThemeId: "matrix-light" });
  });

  it("shows Light look and Dark look when following, one Look row when pinned", () => {
    const onChange = vi.fn();
    const { rerender } = render(<ThemeSourceGroup appearance={DEFAULT_TERMINAL_APPEARANCE} themes={themes} onChange={onChange} />);
    expect(screen.getByLabelText("Light look")).toBeTruthy();
    expect(screen.getByLabelText("Dark look")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Pinned" }));
    expect(onChange).toHaveBeenCalledWith({ themeSource: "pinned" });
    rerender(<ThemeSourceGroup appearance={{ ...DEFAULT_TERMINAL_APPEARANCE, themeSource: "pinned" }} themes={themes} onChange={onChange} />);
    expect(screen.queryByLabelText("Light look")).toBeNull();
    expect(screen.getByLabelText("Look")).toBeTruthy();
  });
});

describe("useTerminalAppearance", () => {
  const doc = (revision: number, padding = 10) => ({ revision, appearance: { ...DEFAULT_TERMINAL_APPEARANCE, padding }, updatedAt: "2026-12-08T01:00:00.000Z" });

  it("select applies within one frame and reconciles with the server", async () => {
    const request = vi.fn(async (_path: string, init?: { method?: string }) =>
      new Response(JSON.stringify(init?.method === "PATCH" ? doc(2, 20) : doc(1)), { status: 200 }));
    const { result } = renderHook(() => useTerminalAppearance(request));
    await waitFor(() => expect(result.current.state.status).toBe("ready"));
    act(() => result.current.update({ padding: 20 }));
    // Applied before the server answers.
    expect(result.current.state).toMatchObject({ status: "ready", appearance: { padding: 20 } });
    await waitFor(() => expect(result.current.state).toMatchObject({ revision: 2, saving: false }));
  });

  it("on a 409 the user's value stays and a conflict is offered; keep mine re-applies on the latest revision", async () => {
    let patches = 0;
    const request = vi.fn(async (_path: string, init?: { method?: string; body?: string }) => {
      if (init?.method !== "PATCH") return new Response(JSON.stringify(doc(patches === 0 ? 1 : 3, 4)), { status: 200 });
      patches += 1;
      if (patches === 1) return new Response(JSON.stringify({ error: "terminal_appearance_conflict", latestRevision: 3 }), { status: 409 });
      expect(JSON.parse(init.body!)).toMatchObject({ baseRevision: 3, patch: { padding: 20 } });
      return new Response(JSON.stringify(doc(4, 20)), { status: 200 });
    });
    const { result } = renderHook(() => useTerminalAppearance(request));
    await waitFor(() => expect(result.current.state.status).toBe("ready"));
    act(() => result.current.update({ padding: 20 }));
    await waitFor(() => expect(result.current.state).toMatchObject({ conflict: true }));
    expect(result.current.state).toMatchObject({ appearance: { padding: 20 } });
    await act(async () => { await result.current.keepMine(); });
    await waitFor(() => expect(result.current.state).toMatchObject({ revision: 4, conflict: false, appearance: { padding: 20 } }));
  });

  it("two quick changes are written in order, each on the revision the previous write returned", async () => {
    const bodies: Array<{ baseRevision: number; patch: Record<string, unknown> }> = [];
    let revision = 1;
    let current = { ...DEFAULT_TERMINAL_APPEARANCE };
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const request = vi.fn(async (_path: string, init?: { method?: string; body?: string }) => {
      if (init?.method !== "PATCH") return new Response(JSON.stringify({ revision, appearance: current, updatedAt: "2026-12-08T01:00:00.000Z" }), { status: 200 });
      const body = JSON.parse(init.body!) as { baseRevision: number; patch: Record<string, unknown> };
      bodies.push(body);
      if (bodies.length === 1) await firstHeld;
      if (body.baseRevision !== revision) return new Response(JSON.stringify({ error: "terminal_appearance_conflict", latestRevision: revision }), { status: 409 });
      revision += 1;
      current = { ...current, ...body.patch } as typeof current;
      return new Response(JSON.stringify({ revision, appearance: current, updatedAt: "2026-12-08T01:00:00.000Z" }), { status: 200 });
    });
    const { result } = renderHook(() => useTerminalAppearance(request));
    await waitFor(() => expect(result.current.state.status).toBe("ready"));
    act(() => result.current.update({ padding: 20 }));
    act(() => result.current.update({ bell: "off" }));
    // Both edits show at once, before any answer.
    expect(result.current.state).toMatchObject({ appearance: { padding: 20, bell: "off" } });
    releaseFirst();
    await waitFor(() => expect(result.current.state).toMatchObject({ revision: 3, saving: false, conflict: false }));
    expect(bodies.map((body) => body.baseRevision)).toEqual([1, 2]);
    expect(bodies[1]!.patch).toEqual({ bell: "off" });
    expect(result.current.state).toMatchObject({ appearance: { padding: 20, bell: "off" } });
  });

  it("a failed save keeps every unsaved edit and the next change sends them all", async () => {
    let fail = true;
    const sent: Array<Record<string, unknown>> = [];
    const request = vi.fn(async (_path: string, init?: { method?: string; body?: string }) => {
      if (init?.method !== "PATCH") return new Response(JSON.stringify(doc(1)), { status: 200 });
      sent.push((JSON.parse(init.body!) as { patch: Record<string, unknown> }).patch);
      if (fail) throw new TypeError("network down");
      return new Response(JSON.stringify(doc(2, 20)), { status: 200 });
    });
    const { result } = renderHook(() => useTerminalAppearance(request));
    await waitFor(() => expect(result.current.state.status).toBe("ready"));
    act(() => result.current.update({ padding: 20 }));
    await waitFor(() => expect(result.current.state).toMatchObject({ error: true, saving: false, appearance: { padding: 20 } }));
    fail = false;
    act(() => result.current.update({ bell: "off" }));
    await waitFor(() => expect(result.current.state).toMatchObject({ error: false, saving: false }));
    expect(sent.at(-1)).toEqual({ padding: 20, bell: "off" });
  });

  it("a refetch after a failed save retries the unsaved edits and keeps the warning until they are saved", async () => {
    let fail = true;
    const sent: Array<Record<string, unknown>> = [];
    const request = vi.fn(async (_path: string, init?: { method?: string; body?: string }) => {
      if (init?.method !== "PATCH") return new Response(JSON.stringify(doc(1)), { status: 200 });
      sent.push((JSON.parse(init.body!) as { patch: Record<string, unknown> }).patch);
      if (fail) throw new TypeError("network down");
      return new Response(JSON.stringify(doc(2, 20)), { status: 200 });
    });
    const { result } = renderHook(() => useTerminalAppearance(request, { refreshOnFocus: true }));
    await waitFor(() => expect(result.current.state.status).toBe("ready"));
    act(() => result.current.update({ padding: 20 }));
    await waitFor(() => expect(result.current.state).toMatchObject({ error: true, saving: false, appearance: { padding: 20 } }));
    // Focusing the window refetches; the write still fails, so the warning stays.
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(sent).toHaveLength(2));
    await waitFor(() => expect(result.current.state).toMatchObject({ error: true, saving: false, appearance: { padding: 20 } }));
    // Once writes work again, the next refetch saves the edits.
    fail = false;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(result.current.state).toMatchObject({ error: false, saving: false, revision: 2, appearance: { padding: 20 } }));
    expect(sent.at(-1)).toEqual({ padding: 20 });
  });

  it("a refetch after a failed save preserves both devices' edits until the user resolves the conflict", async () => {
    let remote = doc(1);
    const bases: number[] = [];
    const request = vi.fn(async (_path: string, init?: { method?: string; body?: string }) => {
      if (init?.method !== "PATCH") return Response.json(remote);
      const input = JSON.parse(init.body!) as { baseRevision: number; patch: { padding: number } };
      bases.push(input.baseRevision);
      if (bases.length === 1) return new Response(null, { status: 503 });
      if (input.baseRevision !== remote.revision) {
        return Response.json({ error: "terminal_appearance_conflict", latestRevision: remote.revision }, { status: 409 });
      }
      remote = doc(remote.revision + 1, input.patch.padding);
      return Response.json(remote);
    });
    const { result } = renderHook(() => useTerminalAppearance(request));
    await waitFor(() => expect(result.current.state.status).toBe("ready"));
    act(() => result.current.update({ padding: 20 }));
    await waitFor(() => expect(result.current.state).toMatchObject({ error: true, saving: false }));

    remote = doc(2, 4);
    await act(async () => { await result.current.reload(); });
    expect(remote).toMatchObject({ revision: 2, appearance: { padding: 4 } });
    expect(result.current.state).toMatchObject({ appearance: { padding: 20 }, conflict: true, saving: false });

    await act(async () => { await result.current.keepMine(); });
    expect(bases.at(-1)).toBe(2);
    expect(result.current.state).toMatchObject({ revision: 3, appearance: { padding: 20 }, conflict: false, saving: false });
  });

  it("retries the same mutation when the save response was lost after the server committed", async () => {
    let remote = doc(1);
    let appliedMutation: string | null = null;
    const request = vi.fn(async (_path: string, init?: { method?: string; body?: string }) => {
      if (init?.method !== "PATCH") return Response.json(remote);
      const { baseRevision, mutationId } = JSON.parse(init.body!) as { baseRevision: number; mutationId: string };
      if (!appliedMutation) {
        appliedMutation = mutationId;
        remote = doc(2, 20);
        return new Response(null, { status: 503 });
      }
      if (mutationId !== appliedMutation) {
        if (baseRevision !== remote.revision) {
          return Response.json({ error: "terminal_appearance_conflict", latestRevision: remote.revision }, { status: 409 });
        }
        remote = doc(3, 20);
      }
      return Response.json(remote);
    });
    const { result } = renderHook(() => useTerminalAppearance(request));
    await waitFor(() => expect(result.current.state.status).toBe("ready"));
    act(() => result.current.update({ padding: 20 }));
    await waitFor(() => expect(result.current.state).toMatchObject({ error: true, saving: false }));
    await act(async () => { await result.current.reload(); });
    expect(result.current.state).toMatchObject({ revision: 2, appearance: { padding: 20 }, conflict: false, error: false, saving: false });
  });

  it("use theirs keeps the conflict and the user's edits when the other device's settings cannot be read", async () => {
    let readFails = false;
    const request = vi.fn(async (_path: string, init?: { method?: string }) => {
      if (init?.method === "PATCH") return new Response(JSON.stringify({ error: "terminal_appearance_conflict", latestRevision: 3 }), { status: 409 });
      if (readFails) throw new TypeError("network down");
      return new Response(JSON.stringify(doc(request.mock.calls.length > 2 ? 3 : 1, 4)), { status: 200 });
    });
    const { result } = renderHook(() => useTerminalAppearance(request));
    await waitFor(() => expect(result.current.state.status).toBe("ready"));
    act(() => result.current.update({ padding: 20 }));
    await waitFor(() => expect(result.current.state).toMatchObject({ conflict: true }));
    readFails = true;
    await act(async () => { await result.current.acceptTheirs(); });
    expect(result.current.state).toMatchObject({ conflict: true, error: true, appearance: { padding: 20 } });
    readFails = false;
    await act(async () => { await result.current.acceptTheirs(); });
    expect(result.current.state).toMatchObject({ conflict: false, error: false, revision: 3, appearance: { padding: 4 } });
  });

  it("is unavailable while the flag is off (503), so the legacy picker stays", async () => {
    const request = vi.fn(async () => new Response(JSON.stringify({ error: "unavailable" }), { status: 503 }));
    const { result } = renderHook(() => useTerminalAppearance(request));
    await waitFor(() => expect(result.current.state.status).toBe("unavailable"));
  });
});
