// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { FilesComputer, FilesTrashReceipt } from "../../packages/ui/src/files";
import { useTransfer } from "../../packages/ui/src/files/use-transfer";

vi.mock("../../packages/ui/src/files/transfer-relay", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/ui/src/files/transfer-relay")>()),
  // A finished move that trashed two source files.
  relayTransfer: async () => ({
    status: "done", copied: 2, skipped: 0, failed: [], sourceRemoved: true, sourceFilesRemoved: 2, sourceFilesKept: 0, sourceFoldersKept: 0,
    sourceTrashReceipts: [
      { path: "a.txt", receipt: { trashPath: ".trash/a.txt" } },
      { path: "b.txt", receipt: { trashPath: ".trash/b.txt" } },
    ],
  }),
}));

/**
 * Codex r3 P1: when "Put originals back" restored a.txt and then failed on b.txt, a retry
 * started again at a.txt, whose receipt was already used (404), and never reached b.txt.
 */
describe("Put originals back after a move", () => {
  it("retries only the originals that are still in Trash", async () => {
    const restored: string[] = [];
    let failB = true;
    const restore = vi.fn(async (receipt: FilesTrashReceipt) => {
      if (receipt.trashPath === ".trash/b.txt" && failB) { failB = false; throw new Error("conflict"); }
      if (restored.includes(receipt.trashPath)) throw new Error("not found");
      restored.push(receipt.trashPath);
    });
    const source = { id: "computer:a", name: "Main", kind: "cloud", status: "online", provider: { mutate: { restore } } } as unknown as FilesComputer;
    const dest = { id: "computer:b", name: "Build", kind: "cloud", status: "online", provider: {} } as unknown as FilesComputer;
    const hook = renderHook(() => useTransfer(() => {}));
    act(() => hook.result.current.start(source, dest, [], "", true));
    await waitFor(() => expect(hook.result.current.state?.result?.status).toBe("done"));

    act(() => hook.result.current.putOriginalsBack());
    await waitFor(() => expect(hook.result.current.state?.putBack).toBe("failed"));
    expect(restored).toEqual([".trash/a.txt"]);

    act(() => hook.result.current.putOriginalsBack());
    await waitFor(() => expect(hook.result.current.state?.putBack).toBe("done"));
    expect(restored).toEqual([".trash/a.txt", ".trash/b.txt"]);
  });
});
