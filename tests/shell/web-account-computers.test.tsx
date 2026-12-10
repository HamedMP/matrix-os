// @vitest-environment jsdom
// Outcome: Web's Inbox computer filter lists every Matrix computer on the account (QA: Main + QA Laptop), not only this
// document's computer. Faults detected: other computers missing; this document's computer under a second id (two
// "Main" choices, or a filter that matches nothing); an invalid slot crashing the Inbox; a failed read throwing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";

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
});
