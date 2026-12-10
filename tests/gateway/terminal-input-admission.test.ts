import { describe, expect, it, vi } from "vitest";
import { HERDR_TERMINAL_WORKSPACE_ID } from "@matrix-os/contracts/herdr-terminals";
import { createTerminalInputAdmission } from "../../packages/gateway/src/terminal-input-admission.js";
import { createTerminalWorkspaceProjectAdmission } from "../../packages/gateway/src/shell/workspace-routes.js";

const PROJECT_WORKSPACE = `tws_${"a".repeat(32)}`;
const MAIN_WORKSPACE = `tws_${"b".repeat(32)}`;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/**
 * Fake fence: each hold records its revocation callback so tests can revoke it
 * exactly as the project cutover fence does.
 */
function fakeHolds() {
  const revocations: Array<() => void> = [];
  const released: number[] = [];
  let next = 0;
  const hold = vi.fn(async (onRevoked: () => void) => {
    const id = next++;
    revocations.push(onRevoked);
    return { release: () => { released.push(id); } };
  });
  return { hold, revocations, released };
}

function gate(options: {
  hold: (onRevoked: () => void) => Promise<{ release(): void } | null>;
  admitOnce?: <T>(operation: () => Promise<T>) => Promise<T>;
  now?: () => number;
  onDenied?: (error: unknown) => void;
}) {
  return createTerminalInputAdmission({
    hold: options.hold,
    admitOnce: options.admitOnce ?? (async (operation) => operation()),
    now: options.now ?? (() => 0),
    recheckIntervalMs: 5_000,
    maxAgeMs: 15_000,
    onDenied: options.onDenied ?? vi.fn(),
  });
}

describe("terminal input admission (resolved once per attachment, revocable)", () => {
  it("admits N input frames with at most one project lookup inside the validity window", async () => {
    const holds = fakeHolds();
    let clock = 0;
    const admission = gate({ hold: holds.hold, now: () => clock });
    const forwarded: number[] = [];

    for (let index = 0; index < 50; index += 1) {
      clock = index * 50;
      await admission.run(() => { forwarded.push(index); });
    }

    expect(forwarded).toHaveLength(50);
    expect(holds.hold).toHaveBeenCalledTimes(1);
  });

  it("re-checks a stale admission in the background without delaying the frame", async () => {
    const holds = fakeHolds();
    let clock = 0;
    const admission = gate({ hold: holds.hold, now: () => clock });
    await admission.run(() => undefined);

    const recheck = deferred<{ release(): void }>();
    holds.hold.mockImplementationOnce(async () => recheck.promise);
    clock = 6_000;
    const forwarded = vi.fn();
    await admission.run(forwarded);
    await admission.run(forwarded);

    expect(forwarded).toHaveBeenCalledTimes(2);
    expect(holds.hold).toHaveBeenCalledTimes(2);
    recheck.resolve({ release: vi.fn() });
    await vi.waitFor(() => expect(holds.released).toEqual([0]));
  });

  it("stops forwarding and reports denial when a background re-check is refused", async () => {
    const holds = fakeHolds();
    let clock = 0;
    const onDenied = vi.fn();
    const admission = gate({ hold: holds.hold, now: () => clock, onDenied });
    await admission.run(() => undefined);

    holds.hold.mockImplementationOnce(async () => { throw new Error("fenced"); });
    clock = 6_000;
    await admission.run(() => undefined);
    await vi.waitFor(() => expect(onDenied).toHaveBeenCalledOnce());

    const forwarded = vi.fn();
    await admission.run(forwarded);
    expect(forwarded).not.toHaveBeenCalled();
    expect(holds.released).toEqual([0]);
  });

  it("blocks frames after a fence revocation until a fresh admission succeeds", async () => {
    const holds = fakeHolds();
    const admission = gate({ hold: holds.hold });
    await admission.run(() => undefined);

    holds.revocations[0]!();
    const fresh = deferred<{ release(): void }>();
    holds.hold.mockImplementationOnce(async () => fresh.promise);
    const forwarded = vi.fn();
    const pending = admission.run(forwarded);
    await Promise.resolve();
    expect(forwarded).not.toHaveBeenCalled();

    fresh.resolve({ release: vi.fn() });
    await pending;
    expect(forwarded).toHaveBeenCalledOnce();
  });

  it("fails the frame when the re-admission after a revocation is refused", async () => {
    const holds = fakeHolds();
    const admission = gate({ hold: holds.hold });
    await admission.run(() => undefined);

    holds.revocations[0]!();
    holds.hold.mockImplementationOnce(async () => { throw new Error("fenced"); });
    const forwarded = vi.fn();
    await expect(admission.run(forwarded)).rejects.toThrow("fenced");
    expect(forwarded).not.toHaveBeenCalled();
  });

  it("does not install a hold that was revoked while it was being acquired", async () => {
    const holds = fakeHolds();
    holds.hold.mockImplementationOnce(async (onRevoked) => {
      onRevoked();
      return { release: vi.fn() };
    });
    const admission = gate({ hold: holds.hold });
    const forwarded = vi.fn();
    await admission.run(forwarded);

    expect(holds.hold).toHaveBeenCalledTimes(2);
    expect(forwarded).toHaveBeenCalledOnce();
  });

  it("awaits a fresh admission after the attachment was idle past the maximum age", async () => {
    const holds = fakeHolds();
    let clock = 0;
    const admission = gate({ hold: holds.hold, now: () => clock });
    await admission.run(() => undefined);

    clock = 20_000;
    holds.hold.mockImplementationOnce(async () => { throw new Error("deleted"); });
    const forwarded = vi.fn();
    await expect(admission.run(forwarded)).rejects.toThrow("deleted");
    expect(forwarded).not.toHaveBeenCalled();
  });

  it("falls back to per-frame admission when no revocable hold is available", async () => {
    const admitOnce = vi.fn(async <T>(operation: () => Promise<T>) => operation());
    const admission = gate({ hold: async () => null, admitOnce });
    const forwarded = vi.fn();
    await admission.run(forwarded);
    await admission.run(forwarded);
    expect(admitOnce).toHaveBeenCalledTimes(2);
    expect(forwarded).toHaveBeenCalledTimes(2);
  });

  it("keeps a working terminal open and admits each frame when a re-check cannot be held", async () => {
    const holds = fakeHolds();
    let clock = 0;
    const onDenied = vi.fn();
    const admitOnce = vi.fn(async <T>(operation: () => Promise<T>) => operation());
    const admission = gate({ hold: holds.hold, now: () => clock, onDenied, admitOnce });
    await admission.run(() => undefined);

    // The fence's hold table is full: the re-check is admitted but cannot be held.
    holds.hold.mockImplementationOnce(async () => null);
    clock = 6_000;
    await admission.run(() => undefined);
    await vi.waitFor(() => expect(holds.released).toEqual([0]));

    const forwarded = vi.fn();
    await admission.run(forwarded);
    await admission.run(forwarded);
    expect(onDenied).not.toHaveBeenCalled();
    expect(forwarded).toHaveBeenCalledTimes(2);
    expect(admitOnce).toHaveBeenCalledTimes(2);
  });

  it("primes the admission at attach and releases the hold on close", async () => {
    const holds = fakeHolds();
    const admission = gate({ hold: holds.hold });
    admission.prime();
    await vi.waitFor(() => expect(holds.hold).toHaveBeenCalledOnce());
    const forwarded = vi.fn();
    await admission.run(forwarded);
    expect(holds.hold).toHaveBeenCalledOnce();

    admission.close();
    expect(holds.released).toEqual([0]);
    await admission.run(forwarded);
    expect(forwarded).toHaveBeenCalledOnce();
  });
});

describe("terminal workspace project admission holds", () => {
  function workspaces() {
    return {
      listWorkspaces: vi.fn(async () => [
        { id: PROJECT_WORKSPACE, scope: "project", projectId: "proj_alpha", tabs: [] },
        { id: MAIN_WORKSPACE, scope: "main", tabs: [] },
      ]),
    };
  }

  it("holds the legacy project admission for a project workspace", async () => {
    const runtime = workspaces();
    const release = vi.fn();
    const holdLegacyAdmission = vi.fn(async () => ({ release }));
    const admission = createTerminalWorkspaceProjectAdmission({
      runtime: runtime as never,
      projectOperationAdmission: { withLegacyAdmission: vi.fn(), holdLegacyAdmission } as never,
    });
    const onRevoked = vi.fn();
    const hold = await admission.holdWorkspace("owner_1", PROJECT_WORKSPACE, "run", onRevoked);

    expect(holdLegacyAdmission).toHaveBeenCalledWith(
      { ownerType: "personal", ownerId: "owner_1", projectId: "proj_alpha", kind: "run" },
      onRevoked,
    );
    hold?.release();
    expect(release).toHaveBeenCalledOnce();
  });

  it("returns an unrevocable hold for non-project and Herdr workspaces", async () => {
    const runtime = workspaces();
    const holdLegacyAdmission = vi.fn();
    const admission = createTerminalWorkspaceProjectAdmission({
      runtime: runtime as never,
      projectOperationAdmission: { withLegacyAdmission: vi.fn(), holdLegacyAdmission } as never,
    });
    await expect(admission.holdWorkspace("owner_1", MAIN_WORKSPACE, "run", vi.fn())).resolves.not.toBeNull();
    await expect(admission.holdWorkspace("owner_1", HERDR_TERMINAL_WORKSPACE_ID, "run", vi.fn())).resolves.not.toBeNull();
    expect(runtime.listWorkspaces).toHaveBeenCalledOnce();
    expect(holdLegacyAdmission).not.toHaveBeenCalled();
  });

  it("rejects a workspace that no longer exists", async () => {
    const admission = createTerminalWorkspaceProjectAdmission({
      runtime: workspaces() as never,
      projectOperationAdmission: { withLegacyAdmission: vi.fn(), holdLegacyAdmission: vi.fn() } as never,
    });
    await expect(admission.holdWorkspace("owner_1", `tws_${"c".repeat(32)}`, "run", vi.fn()))
      .rejects.toMatchObject({ code: "not_found" });
  });

  it("asks for per-frame admission when the project admission cannot hold", async () => {
    const admission = createTerminalWorkspaceProjectAdmission({
      runtime: workspaces() as never,
      projectOperationAdmission: { withLegacyAdmission: vi.fn() } as never,
    });
    await expect(admission.holdWorkspace("owner_1", PROJECT_WORKSPACE, "run", vi.fn())).resolves.toBeNull();
  });
});
