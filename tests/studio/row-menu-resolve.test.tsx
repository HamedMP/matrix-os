// @vitest-environment jsdom
// Outcome (WS-4 L10.2 copy-resume, WS-1's native resume source): a row-menu item can decide whether it shows by asking
// asynchronously when the menu opens. resolve(ctx, signal) runs once per open with the row's original context; the item
// is hidden while pending, on false and on error; closing the menu or changing the row aborts and discards it; the
// next open asks again (no cache); run gets the same row's context.
// Faults detected: an item flashing before it is known, a stale answer for a different row or a closed menu showing,
// a cached answer surviving a reopen, the resolver never aborted.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerSidebarRowMenu, RegistryRowMenu, sidebarRowMenus, type RowMenuContext } from "@matrix-os/ui/studio";

afterEach(() => { cleanup(); sidebarRowMenus.clear(); });

const row = (id: string) => ({ type: "computer", key: id, computer: { id } }) as never;
function gate() {
  let settle!: (value: boolean) => void;
  let fail!: (error: unknown) => void;
  const promise = new Promise<boolean>((resolve, reject) => { settle = resolve; fail = reject; });
  return { promise, settle, fail };
}
function setup(resolve: (ctx: RowMenuContext, signal: AbortSignal) => Promise<boolean>) {
  const run = vi.fn();
  registerSidebarRowMenu({ id: "t.open", rowKinds: ["computer"], group: "open", label: "Open", run: vi.fn() });
  registerSidebarRowMenu({ id: "t.resume", rowKinds: ["computer"], group: "share", label: "Copy resume command", resolve, run });
  const view = render(<RegistryRowMenu row={row("computer:a")} isFlagOn={() => true}><button type="button">row</button></RegistryRowMenu>);
  return { run, view };
}
const open = async () => { fireEvent.contextMenu(screen.getByRole("button", { name: "row" })); return screen.findByRole("menu"); };
const resumeItem = () => screen.queryByRole("menuitem", { name: "Copy resume command" });

describe("row menu resolve", () => {
  it("hides the item while pending, shows it on true, and runs it with the same row's context", async () => {
    const answer = gate();
    const resolve = vi.fn(() => answer.promise);
    const { run } = setup(resolve);
    const menu = await open();
    expect(within(menu).getByRole("menuitem", { name: "Open" })).toBeInTheDocument();
    expect(resumeItem()).toBeNull();
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ rowKind: "computer", id: "computer:a" }), expect.any(AbortSignal));
    await act(async () => { answer.settle(true); await answer.promise; });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy resume command" }));
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ id: "computer:a" }));
  });

  it("stays hidden on false or an error", async () => {
    const answer = gate();
    setup(() => answer.promise);
    await open();
    await act(async () => { answer.fail(new Error("unavailable")); await answer.promise.catch(() => undefined); });
    expect(resumeItem()).toBeNull();
  });

  it("closing aborts and discards; the next open asks again", async () => {
    const answers = [gate(), gate()];
    const signals: AbortSignal[] = [];
    const resolve = vi.fn((_ctx: RowMenuContext, signal: AbortSignal) => { signals.push(signal); return answers[signals.length - 1]!.promise; });
    setup(resolve);
    const menu = await open();
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(signals[0]!.aborted).toBe(true);
    await act(async () => { answers[0]!.settle(true); await answers[0]!.promise; });
    await open();
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(resumeItem()).toBeNull();
  });

  it("a row change while open aborts the old answer and asks for the new row", async () => {
    const answers = [gate(), gate()];
    const signals: AbortSignal[] = [];
    const resolve = vi.fn((_ctx: RowMenuContext, signal: AbortSignal) => { signals.push(signal); return answers[signals.length - 1]!.promise; });
    const { view } = setup(resolve);
    await open();
    view.rerender(<RegistryRowMenu row={row("computer:b")} isFlagOn={() => true}><button type="button">row</button></RegistryRowMenu>);
    await waitFor(() => expect(resolve).toHaveBeenCalledTimes(2));
    expect(signals[0]!.aborted).toBe(true);
    expect(resolve).toHaveBeenLastCalledWith(expect.objectContaining({ id: "computer:b" }), expect.any(AbortSignal));
    await act(async () => { answers[0]!.settle(true); await answers[0]!.promise; });
    expect(resumeItem()).toBeNull();
  });

  it("rechecks a session when only its computer changes", async () => {
    const first = gate();
    const seen: AbortSignal[] = [];
    const resolve = vi.fn((context: RowMenuContext, signal: AbortSignal) => {
      seen.push(signal);
      return context.computerId === "computer:main" ? first.promise : Promise.resolve(false);
    });
    registerSidebarRowMenu({ id: "session.open", rowKinds: ["session"], group: "open", label: "Open", run: vi.fn() });
    registerSidebarRowMenu({ id: "session.resume", rowKinds: ["session"], group: "open", label: "Copy resume command", resolve, run: vi.fn() });
    const mount = (computerId: string) => <RegistryRowMenu
      row={{ type: "session", key: "shared", depth: 2, computerId, projectId: "project",
        session: { id: "workspace:tab", title: "Agent", kind: "terminal", status: "working", incarnation: "same" } }}
      isFlagOn={() => true}><button type="button">row</button></RegistryRowMenu>;
    const view = render(mount("computer:main"));
    await open();
    await waitFor(() => expect(resolve).toHaveBeenCalledTimes(1));
    view.rerender(mount("computer:build"));
    await waitFor(() => expect(resolve).toHaveBeenCalledTimes(2));
    expect(resolve).toHaveBeenLastCalledWith(expect.objectContaining({ computerId: "computer:build" }), expect.any(AbortSignal));
    expect(seen[0]?.aborted).toBe(true);
    await act(async () => { first.settle(true); await first.promise; });
    expect(resumeItem()).toBeNull();
  });

});
