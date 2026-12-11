import { describe, expect, it, vi } from "vitest";
import type { StudioCloneHereInput, StudioCloneResult, StudioProjectCheckoutPort } from "@matrix-os/contracts/studio";
import { createDesktopProjectPageHost, type DesktopProjectPageTarget } from "@desktop/renderer/src/features/studio/desktop-project-page-host";

const projectId = "proj_matrix";
const computerId = "ssh:ci";
const attempt = { projectId, computerId, clientRequestId: "req_clone-ci" };
const input: StudioCloneHereInput = { ...attempt, parentFolder: "/home/ci/projects", name: "matrix" };
const pending: StudioCloneResult = { ...attempt, status: "pending" };
const checkout = { projectId, computerId, checkoutId: "checkout_ci", path: "/home/ci/projects/matrix",
  git: { branch: "main", ahead: 0, behind: 0, status: "clean" as const } };
const available = {
  projectId, name: "matrix", homeComputerId: null, homeState: "unset" as const, checkouts: [checkout],
  targets: [{ computerId, state: { status: "ready" as const, checkouts: [{ projectId, computerId, checkoutId: checkout.checkoutId }] } }],
};

function fixture() {
  const owner = new AbortController();
  const lifetime = new AbortController();
  const cloneHere = vi.fn<StudioProjectCheckoutPort["cloneHere"]>().mockResolvedValue(pending);
  const getCloneHere = vi.fn<StudioProjectCheckoutPort["getCloneHere"]>().mockResolvedValue(pending);
  const readProject = vi.fn<StudioProjectCheckoutPort["readProject"]>().mockResolvedValue({
    projectId, name: "matrix", homeComputerId: null, homeState: "unset", checkouts: [], targets: [],
  });
  let current: DesktopProjectPageTarget = {
    computerId, ownerKey: "installation", key: "ssh-ci-verified", signal: lifetime.signal, clonePort: { cloneHere, getCloneHere },
  };
  const openFolder = vi.fn();
  const host = createDesktopProjectPageHost({
    catalog: { key: "installation", signal: owner.signal, readProject },
    computerFor: () => ({ name: "ci" }),
    targetFor: (id) => id === computerId ? current : null,
    openFolder,
  });
  return {
    host, owner, cloneHere, getCloneHere, readProject, openFolder,
    replaceTarget: (target: Partial<DesktopProjectPageTarget>) => { current = { ...current, ...target }; },
  };
}

describe("Electron Project page’s installed-owner and exact target port", () => {
  it("uses the owner read and dispatches Clone here only through the exact saved target", async () => {
    const port = fixture();
    await expect(port.host.catalog?.readProject(projectId)).resolves.toMatchObject({ projectId });
    const binding = port.host.cloneBindingFor(computerId)!;
    await expect(binding.cloneHere({ ...input, computerId: "local" })).rejects.toMatchObject({ code: "wrong_target" });
    expect(port.cloneHere).not.toHaveBeenCalled();
    await expect(binding.cloneHere(input)).resolves.toEqual(pending);
    expect(port.cloneHere).toHaveBeenCalledWith(input, expect.any(AbortSignal));
    await expect(binding.getCloneHere(attempt)).resolves.toEqual(pending);
    expect(port.getCloneHere).toHaveBeenCalledWith(attempt, expect.any(AbortSignal));
  });

  it("retires a late success and prevents retry when a saved SSH row is rebound", async () => {
    const port = fixture();
    const reply = Promise.withResolvers<StudioCloneResult>();
    port.cloneHere.mockReturnValue(reply.promise);
    const binding = port.host.cloneBindingFor(computerId)!;
    const cloning = binding.cloneHere(input);
    port.replaceTarget({ signal: new AbortController().signal });
    reply.resolve(pending);
    await expect(cloning).rejects.toMatchObject({ code: "wrong_target" });
    await expect(binding.getCloneHere(attempt)).rejects.toMatchObject({ code: "wrong_target" });
    expect(port.getCloneHere).not.toHaveBeenCalled();
  });

  it("refuses a different catalog owner and keeps a Folder open on its verified computer", async () => {
    const port = fixture();
    port.readProject.mockResolvedValue(available);
    await port.host.openCheckout?.(checkout);
    expect(port.openFolder).toHaveBeenCalledExactlyOnceWith(checkout, expect.any(AbortSignal));
    port.replaceTarget({ ownerKey: "platform" });
    expect(port.host.cloneBindingFor(computerId)).toBeNull();
    await port.host.openCheckout?.(checkout);
    expect(port.openFolder).toHaveBeenCalledOnce();
  });

  it("never opens a stale checkout path on a replacement computer with the same sidebar ID", async () => {
    const port = fixture();
    port.replaceTarget({ signal: new AbortController().signal });
    port.readProject.mockResolvedValue({ ...available, targets: [{ computerId, state: { status: "ready", checkouts: [] } }] });
    await expect(port.host.openCheckout?.(checkout)).rejects.toMatchObject({ code: "wrong_target" });
    expect(port.openFolder).not.toHaveBeenCalled();
  });

  it("discards a late checkout verification when navigation covers the Project page", async () => {
    const port = fixture();
    const reply = Promise.withResolvers<Awaited<ReturnType<StudioProjectCheckoutPort["readProject"]>>>();
    port.readProject.mockReturnValue(reply.promise);
    const observer = new AbortController();
    const opening = port.host.openCheckout?.(checkout, observer.signal);
    observer.abort();
    reply.resolve(available);
    await opening;
    expect(port.openFolder).not.toHaveBeenCalled();
  });
});
