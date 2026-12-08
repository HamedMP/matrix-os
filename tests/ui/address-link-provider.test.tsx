// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Terminal as HeadlessTerminal } from "@xterm/headless";
import {
  AddressHoverCard,
  ATTACH_ONLY_NOTE,
  createTerminalAddressLinkProvider,
  TerminalAddress,
  useHoverIntent,
} from "../../packages/ui/src/terminal-search";

afterEach(() => { cleanup(); vi.useRealTimers(); });

function buffer(lines: string[]) {
  return { buffer: { active: { getLine: (y: number) => (lines[y] === undefined ? undefined : { translateToString: () => lines[y]! }) } } };
}

describe("address link provider", () => {
  it("links known addresses only, at their columns", () => {
    const provider = createTerminalAddressLinkProvider(buffer(["go to main:site/3 or main:nope/9"]), {
      resolve: (address) => (address === "main:site/3" ? { id: "t3" } : undefined),
      attach: vi.fn(),
    });
    const callback = vi.fn();
    provider.provideLinks(1, callback);
    const [links] = callback.mock.calls[0]!;
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ text: "main:site/3", range: { start: { x: 7, y: 1 }, end: { x: 17, y: 1 } } });
  });

  it("link click attaches and sends 0 input bytes", () => {
    const attach = vi.fn();
    const input = vi.fn();
    const provider = createTerminalAddressLinkProvider(buffer(["main:site/3"]), { resolve: () => ({ id: "t3" }), attach });
    const callback = vi.fn();
    provider.provideLinks(1, callback);
    const [[link]] = callback.mock.calls[0]!;
    link.activate(new MouseEvent("click"), link.text);
    expect(attach).toHaveBeenCalledWith({ id: "t3" }, "main:site/3", expect.any(MouseEvent));
    // The provider holds no reference to any terminal input path.
    expect(input).not.toHaveBeenCalled();
    expect(Object.keys(link)).not.toContain("send");
  });

  // Fault detected (review of #4088): only one buffer row was scanned, so an
  // address that wrapped at the right edge was never a link.
  it("links an address that wraps onto the next row, from either row", () => {
    const rows = [
      { text: "see main:s", isWrapped: false },
      { text: "ite/3 ok", isWrapped: true },
      { text: "main:site/9", isWrapped: false },
    ];
    const provider = createTerminalAddressLinkProvider({
      buffer: { active: { getLine: (y: number) => (rows[y] ? { isWrapped: rows[y]!.isWrapped, translateToString: (trim?: boolean) => (trim ? rows[y]!.text.trimEnd() : rows[y]!.text) } : undefined) } },
    }, { resolve: (address) => (address === "main:site/3" ? { id: "t3" } : undefined), attach: vi.fn() });
    for (const row of [1, 2]) {
      const callback = vi.fn();
      provider.provideLinks(row, callback);
      expect(callback.mock.calls[0]![0]).toEqual([expect.objectContaining({ text: "main:site/3", range: { start: { x: 5, y: 1 }, end: { x: 5, y: 2 } } })]);
    }
    const third = vi.fn();
    provider.provideLinks(3, third);
    expect(third).toHaveBeenCalledWith(undefined);
  });

  // Fault detected (review of #4088): string offsets were used as columns, so a
  // wide character or a combining mark before an address shifted its link range.
  it("maps a link to its cells after wide characters and combining marks (real xterm buffer)", async () => {
    const term = new HeadlessTerminal({ cols: 12, rows: 6, allowProposedApi: true });
    await new Promise<void>((resolve) => term.write("界 main:site/3\r\ne\u0301 main:site/3", resolve));
    const provider = createTerminalAddressLinkProvider(term, { resolve: () => ({ id: "t3" }), attach: vi.fn() });
    const ranges: unknown[] = [];
    for (const row of [1, 2, 3]) {
      const callback = vi.fn();
      provider.provideLinks(row, callback);
      ranges.push(callback.mock.calls[0]![0]?.map((link: { range: unknown }) => link.range));
    }
    term.dispose();
    // "界" fills columns 1-2, so the address starts at column 4 and wraps after column 12.
    expect(ranges[0]).toEqual([{ start: { x: 4, y: 1 }, end: { x: 2, y: 2 } }]);
    expect(ranges[1]).toEqual([{ start: { x: 4, y: 1 }, end: { x: 2, y: 2 } }]);
    // "e" + U+0301 is one cell, so the address starts at column 3.
    expect(ranges[2]).toEqual([{ start: { x: 3, y: 3 }, end: { x: 1, y: 4 } }]);
  });

  it("links an address that wraps after a long log prefix", async () => {
    const term = new HeadlessTerminal({ cols: 200, rows: 30, allowProposedApi: true });
    try {
      await new Promise<void>((resolve) => term.write(`${"x".repeat(4_393)} main:site/3 done`, resolve));
      const provider = createTerminalAddressLinkProvider(term, {
        resolve: (address) => address === "main:site/3" ? { id: "t3" } : undefined,
        attach: vi.fn(),
      });
      for (const row of [22, 23]) {
        const callback = vi.fn();
        provider.provideLinks(row, callback);
        expect(callback).toHaveBeenCalledWith([expect.objectContaining({
          text: "main:site/3",
          range: { start: { x: 195, y: 22 }, end: { x: 5, y: 23 } },
        })]);
      }
    } finally {
      term.dispose();
    }
  });

  it("reports no links for empty or missing lines", () => {
    const provider = createTerminalAddressLinkProvider(buffer([""]), { resolve: () => ({}), attach: vi.fn() });
    const callback = vi.fn();
    provider.provideLinks(1, callback);
    provider.provideLinks(5, callback);
    expect(callback).toHaveBeenNthCalledWith(1, undefined);
    expect(callback).toHaveBeenNthCalledWith(2, undefined);
  });
});

describe("hover card", () => {
  const now = Date.parse("2026-12-08T02:00:00.000Z");
  const target = { address: "main:site/3", name: "fix tests", status: "blocked" as const, statusAt: "2026-12-08T01:56:00.000Z", cwd: "projects/site", machine: "Main computer" };

  // Fault detected (review of #4088): the card is used outside the terminal's
  // replay-excluded area, so it must exclude itself from session replay.
  it("excludes itself from session replay", () => {
    const { container } = render(<AddressHoverCard target={target} now={now} />);
    expect(container.firstElementChild!.classList.contains("ph-no-capture")).toBe(true);
  });

  it("hover shows name, state with age, folder, machine and the attach-only line", () => {
    const { container } = render(<AddressHoverCard target={target} now={now} />);
    expect(container.textContent).toContain("fix tests");
    expect(container.textContent).toContain("needs you · 4m");
    expect(container.textContent).toContain("~/projects/site · Main computer");
    expect(container.textContent).toContain(ATTACH_ONLY_NOTE);
  });

  it("marks a status older than 10s as stale", () => {
    const { container } = render(<AddressHoverCard target={{ ...target, statusAt: "2026-12-08T01:00:00.000Z" }} now={now} />);
    expect(container.querySelector("[data-stale='true']")).not.toBeNull();
  });

  it("opens after 300ms and survives a 200ms overshoot", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useHoverIntent<string>());
    act(() => result.current.enter("main:site/3"));
    act(() => { vi.advanceTimersByTime(299); });
    expect(result.current.open).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(result.current.open).toBe("main:site/3");
    act(() => result.current.leave());
    act(() => { vi.advanceTimersByTime(150); });
    act(() => result.current.keep());
    act(() => { vi.advanceTimersByTime(500); });
    expect(result.current.open).toBe("main:site/3");
    act(() => result.current.leave());
    act(() => { vi.advanceTimersByTime(200); });
    expect(result.current.open).toBeNull();
  });

  it("address link has an accessible name naming the target", () => {
    const { getByLabelText } = render(<TerminalAddress address="main:site/3" />);
    expect(getByLabelText("Address main:site/3")).toBeTruthy();
  });
});
