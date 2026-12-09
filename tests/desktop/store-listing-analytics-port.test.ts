import { describe, expect, it, vi } from "vitest";
import { createElectronStorePort } from "@desktop/renderer/src/features/store/electron-store-port";
import type { ApiClient } from "@desktop/renderer/src/lib/api";

// Codex r7 P1-7. Fault: Electron Desktop's Store transport had no analytics read, so the Store
// client answered "not recorded" for every listing without asking the computer.
describe("Electron Store transport: listing analytics", () => {
  it("asks the connected computer's runtime for the listing's analytics", async () => {
    const report = { listingId: "aaaaaaaaaaaa:garden-planner", days: 30 };
    const get = vi.fn(async () => report);
    const forRuntime = vi.fn(() => ({ get }));
    const port = createElectronStorePort({ forRuntime } as unknown as ApiClient, "primary", "app.matrix-os.com", () => undefined);
    const signal = new AbortController().signal;
    expect(await port.listingAnalytics?.("aaaaaaaaaaaa:garden-planner", signal)).toEqual(report);
    expect(forRuntime).toHaveBeenCalledWith("primary");
    expect(get).toHaveBeenCalledWith("/api/store/publisher/listings/aaaaaaaaaaaa%3Agarden-planner/analytics", expect.objectContaining({ signal }));
  });
});

// Codex r7 P2-3. Fault: New version reopened the submitted draft instead of starting the next one.
describe("Electron Store transport: new version draft", () => {
  it("asks for a new-version draft only when told to", async () => {
    const post = vi.fn(async () => ({}));
    const port = createElectronStorePort({ forRuntime: () => ({ post }) } as unknown as ApiClient, "primary", "app.matrix-os.com", () => undefined);
    await port.draftCreate("garden-planner", { newVersion: true });
    await port.draftCreate("garden-planner");
    expect(post.mock.calls.map(call => (call as unknown[])[1])).toEqual([
      { type: "create", appSlug: "garden-planner", newVersion: true },
      { type: "create", appSlug: "garden-planner" },
    ]);
  });
});

// UI review (8f11780da9): the org refusal's block reaches the Store client on Electron Desktop too.
describe("Electron Store transport: org refusal details", () => {
  it("keeps a valid block from the refusal and drops an invalid one", async () => {
    const { AppError } = await import("@desktop/shared/app-error");
    const { StoreRequestError } = await import("@matrix-os/ui/store");
    const block = { org: { id: "org_acme", name: "Acme" }, listingId: "abc:garden", versionId: "abc:garden@1.1.0" };
    let payload: unknown = { error: "org_approval_required", block };
    const post = vi.fn(async () => { throw new AppError("server", { detail: "org_approval_required", httpStatus: 423, payload: payload as Record<string, unknown> }); });
    const port = createElectronStorePort({ forRuntime: () => ({ post }) } as unknown as ApiClient, "primary", "app.matrix-os.com", () => undefined);
    const refused = await port.updateApp("garden", false).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(StoreRequestError);
    expect((refused as InstanceType<typeof StoreRequestError>).block).toEqual(block);
    payload = { error: "org_approval_required", block: { org: { id: "org_acme" } } };
    const invalid = await port.updateApp("garden", false).catch((error: unknown) => error);
    expect((invalid as InstanceType<typeof StoreRequestError>).code).toBe("org_approval_required");
    expect((invalid as InstanceType<typeof StoreRequestError>).block).toBeUndefined();
  });
});
