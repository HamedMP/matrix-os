// Outcome: Electron's "Open folder… › From a Git URL" clones into a new folder on the computer whose row it was opened
// from, through WS-4's POST /api/projects/clone-folder, and returns the new home-relative folder (no projectId).
// Faults detected: the clone sent to the current computer from another computer's row, the old /api/projects/clone
// used, a retry minting a new request id, a gateway error code shown raw, a non-canonical folder accepted, This Mac
// or an SSH machine sent a request it can't serve.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));

import { createDesktopGitUrlMode } from "@desktop/renderer/src/features/board/clone-folder";
import { AppError } from "@desktop/shared/app-error";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useRuntimeComputers } from "@desktop/renderer/src/stores/runtime-computers";

const computer = (runtimeSlot: string, label: string) => ({ handle: "ava", runtimeSlot, label, kind: "hosted", availability: "available", gatewayPath: `/vm/ava/~runtime/${runtimeSlot}`, capabilities: [] });

function connect(post: ReturnType<typeof vi.fn>, other?: ReturnType<typeof vi.fn>) {
  const forRuntime = vi.fn(() => ({ post: other ?? post }));
  useConnection.setState({ api: { post, forRuntime } as never, runtimeSlot: "primary" } as never);
  useRuntimeComputers.setState({ computers: [computer("primary", "Main computer"), computer("owned-1a2b3c4d", "kiki-staging")] } as never);
  return forRuntime;
}

afterEach(() => {
  useConnection.setState({ api: null, runtimeSlot: null } as never);
  useRuntimeComputers.setState({ computers: [] } as never);
});

describe("Electron From a Git URL", () => {
  it("clones on the current computer through clone-folder and returns the folder", async () => {
    const post = vi.fn(async () => ({ folder: "code/billing-api" }));
    connect(post);
    const mode = createDesktopGitUrlMode();
    expect(await mode.submit("northwind/Billing-API", { computerId: "computer:primary", parentFolder: "code" }, new AbortController().signal)).toEqual({ ok: true, folder: "code/billing-api" });
    expect(post).toHaveBeenCalledWith("/api/projects/clone-folder", { url: "https://github.com/northwind/Billing-API", parentFolder: "code", name: "billing-api", clientRequestId: expect.stringMatching(/^req_desktop_clone_folder_/) }, expect.objectContaining({ timeoutMs: 310_000 }));
  });

  it("from another Matrix computer's row, clones there through that computer's client", async () => {
    const current = vi.fn();
    const other = vi.fn(async () => ({ folder: "notes" }));
    const forRuntime = connect(current, other);
    expect(await createDesktopGitUrlMode().submit("a/notes", { computerId: "computer:owned-1a2b3c4d", parentFolder: "" }, new AbortController().signal)).toEqual({ ok: true, folder: "notes" });
    expect(forRuntime).toHaveBeenCalledWith("owned-1a2b3c4d");
    expect(current).not.toHaveBeenCalled();
  });

  it("reuses the request id on retry, maps error codes, and refuses a non-canonical folder", async () => {
    const post = vi.fn()
      .mockRejectedValueOnce(new AppError("server", { detail: "folder_conflict", httpStatus: 409 }))
      .mockResolvedValueOnce({ folder: "/etc" });
    connect(post);
    const mode = createDesktopGitUrlMode();
    const place = { computerId: "computer:primary", parentFolder: "code" };
    expect(await mode.submit("a/b", place, new AbortController().signal)).toEqual({ ok: false, error: "A folder with that name already exists there." });
    expect(await mode.submit("a/b", place, new AbortController().signal)).toEqual({ ok: false, error: "Couldn't clone the repository. Try again." });
    expect(post.mock.calls[1]![1].clientRequestId).toBe(post.mock.calls[0]![1].clientRequestId);
  });

  it("This Mac and SSH machines say clones go on a Matrix computer and send nothing", async () => {
    const post = vi.fn();
    connect(post);
    for (const computerId of ["local", "ssh:build-server"]) {
      expect(await createDesktopGitUrlMode().submit("a/b", { computerId, parentFolder: "" }, new AbortController().signal)).toEqual({ ok: false, error: "Cloning here isn't available yet. Use a Matrix computer." });
    }
    expect(post).not.toHaveBeenCalled();
  });
});
