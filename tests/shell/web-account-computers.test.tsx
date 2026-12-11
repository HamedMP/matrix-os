// @vitest-environment jsdom
// Outcome: Web's Inbox computer filter lists every Matrix computer on the account (QA: Main + QA Laptop), not only this
// document's computer. Faults detected: other computers missing; this document's computer under a second id (two
// "Main" choices, or a filter that matches nothing); an invalid slot crashing the Inbox; a failed read throwing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

const list = vi.hoisted(() => vi.fn());
vi.mock("@/lib/matrix-client", () => ({ getShellMatrixClient: () => ({ computers: { list } }) }));

import { useWebAccountComputers, webAccountComputers } from "../../shell/src/components/studio/use-web-account-computers";

afterEach(() => { cleanup(); list.mockReset(); });

describe("Web account computers", () => {
  it("maps this document's slot to its Studio id and the rest to computer:<slot>, with display names", () => {
    const items = [{ runtimeSlot: "primary", label: "Main Computer" }, { runtimeSlot: "qa-laptop", label: "QA Laptop" }, { runtimeSlot: "Bad!", label: "x" }];
    expect(webAccountComputers(items, "primary", "computer:primary")).toEqual([
      { id: "computer:primary", label: "Main computer" }, { id: "computer:qa-laptop", label: "QA Laptop" },
    ]);
  });

  it("reads the account inventory once with a signal, and a failed read lists nothing", async () => {
    list.mockResolvedValueOnce({ items: [{ runtimeSlot: "primary", label: "Main Computer" }, { runtimeSlot: "qa-laptop", label: "QA Laptop" }] });
    const { result } = renderHook(() => useWebAccountComputers("computer:primary"));
    await waitFor(() => expect(result.current).toHaveLength(2));
    expect(list).toHaveBeenCalledWith({}, { signal: expect.any(AbortSignal) });
    cleanup();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    list.mockRejectedValueOnce(new TypeError("offline"));
    const failed = renderHook(() => useWebAccountComputers("computer:primary"));
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(failed.result.current).toEqual([]);
    warn.mockRestore();
  });

  it("hides the previous account's inventory while the new owner loads", async () => {
    const first = { runtimeSlot: "primary", label: "Main Computer", handle: "owner-a" };
    const second = { runtimeSlot: "staging", label: "Additional Computer", handle: "owner-b" };
    const old = Promise.withResolvers<{ items: typeof first[] }>();
    const next = Promise.withResolvers<{ items: typeof second[] }>();
    list.mockResolvedValueOnce({ items: [first] }).mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    const view = renderHook(({ authority }) => useWebAccountComputers("computer:primary", authority), { initialProps: { authority: "a:1" } });
    await waitFor(() => expect(view.result.current).toEqual([{ id: "computer:primary", label: "Main computer" }]));

    view.rerender({ authority: "a:2" });
    expect(view.result.current).toEqual([]);
    view.rerender({ authority: "b:1" });
    await act(async () => { old.resolve({ items: [first] }); });
    expect(view.result.current).toEqual([]);
    expect(list.mock.calls[1]?.[1].signal.aborted).toBe(true);
    await act(async () => { next.resolve({ items: [second] }); });
    expect(view.result.current).toEqual([{ id: "computer:staging", label: "Additional computer" }]);
  });
});
