// @vitest-environment jsdom
// Spec 2789 §19 (ENG-767): a shared item (chat, terminal, project, folder, file) opens in one Studio tab whose ref is
// the contract's first-class `{ kind: "shared" }` locator (WS-3 59a522654f), follows the Team rail, and re-authorizes
// against the owner runtime on every mount before showing anything of the resource.
// Faults detected: a tab ref carrying an organization id, role or label (or failing the tab contract); a reopen
// building a different tab key (a second tab instead of focus); a newer generation opening a second tab or an older one
// rolling the tab back; a restored tab losing its exact locator (window/os-view path round trip) or a tampered path
// restoring; the tab not selecting the Team rail; the reauthorize adapter accepting a scope for another
// id/owner/kind/organization/runtime, rolling back to an older authority generation, or showing a server message; the
// surface rendering resource content before "ok", auto-retrying after revocation, retrying without bound, or caching
// across locators; the terminal incarnation not reaching the per-kind view or not flowing back to the tab (ENG-570).
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { StudioTabRefSchema, studioTabKey, type StudioSharedTabRef, type StudioTabRef } from "@matrix-os/contracts/studio";
import {
  createStudioSharedReauthorize, isStudioSharedRef, mergeStudioSharedRef, openStudioShared, parseStudioSharedPath, registerStudioBuiltins,
  StudioSharedContext, StudioSharedSurface, studioHost, studioSharedLocator, studioSharedPath, studioSharedRef, tabSurfaceMeta, tabSurfaces,
  verifyStudioSharedScope, type StudioSharedAccess, type StudioSharedHost, type StudioSharedLocator,
} from "@matrix-os/ui/studio";
import { CollaborationDirectError } from "@matrix-os/ui";

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const SCOPE_ID = "6f1c2a4e-0b7d-4c1e-9a52-3e8f7d6c5b4a";
const ORG = "org_2AlphaTeam";
const LOCATOR: StudioSharedLocator = {
  scopeId: SCOPE_ID, runtimeId: "vps:0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f", ownerId: "user_2NNEqL2nrIRdJ194ndJqAHwEfxC",
  kind: "terminal", authorityGeneration: 4, terminalIncarnation: "inc_7f3a",
};

function scope(overrides: Record<string, unknown> = {}) {
  return {
    id: SCOPE_ID, ownerId: LOCATOR.ownerId, organizationId: ORG, kind: "terminal", resourceId: "tws_a:tt_b",
    membershipMode: "direct", lifecycle: "shared", revision: "3", authEpoch: "1", authorityGeneration: "4", role: "editor",
    capabilities: { read: true, discuss: true, manageMembers: false, requestAi: false, observeTerminal: true, controlTerminal: true, stopTerminal: false },
    ...overrides,
  };
}
/** A host read: the scope plus the runtime of the signed direct session that answered (here, the tab's). */
const read = (overrides: Record<string, unknown> = {}) => ({ scope: scope(overrides), runtimeId: LOCATOR.runtimeId });

const SHARED_REF: StudioSharedTabRef = {
  kind: "shared", resourceKind: "terminal", scopeId: SCOPE_ID, runtimeId: LOCATOR.runtimeId, ownerId: LOCATOR.ownerId,
  authorityGeneration: 4, terminalIncarnation: "inc_7f3a",
};

describe("openStudioShared", () => {
  it("opens the contract's shared ref, holding only the locator, valid for the tab contract, and restorable exactly", () => {
    const openTab = vi.fn();
    const unbind = studioHost.bind({ openTab, openSettings: vi.fn() });
    try {
      expect(openStudioShared(LOCATOR, { title: "deploy logs" })).toBe(true);
    } finally { unbind(); }
    expect(openTab).toHaveBeenCalledTimes(1);
    const [ref, options] = openTab.mock.calls[0] as [StudioTabRef, { title?: string }];
    expect(options).toEqual({ title: "deploy logs" });
    expect(StudioTabRefSchema.safeParse(ref).success).toBe(true);
    expect(ref).toEqual(SHARED_REF);
    expect(studioTabKey(ref)).toBe(`shared|${SCOPE_ID}`);
    // No organization id, role, label or content travels in the ref.
    const serialized = JSON.stringify(ref);
    for (const leaked of [ORG, "editor", "viewer", "deploy logs"]) expect(serialized).not.toContain(leaked);
    // A restore (the persisted ref, re-parsed) yields the exact locator.
    expect(studioSharedLocator(StudioTabRefSchema.parse(JSON.parse(serialized)))).toEqual(LOCATOR);
    expect(isStudioSharedRef(ref)).toBe(true);
  });

  it("keys a tab by scope: the same item (any generation) shares a key, another item does not", () => {
    const a = studioSharedRef(LOCATOR)!;
    expect(studioTabKey(studioSharedRef({ ...LOCATOR })!)).toBe(studioTabKey(a));
    expect(studioTabKey(studioSharedRef({ ...LOCATOR, authorityGeneration: 9 })!)).toBe(studioTabKey(a));
    expect(studioTabKey(studioSharedRef({ ...LOCATOR, scopeId: "0d3b5f7a-1c2e-4f6a-8b9c-0d1e2f3a4b5c" })!)).not.toBe(studioTabKey(a));
    const chat = studioSharedRef({ scopeId: SCOPE_ID, runtimeId: "owned-ab12", ownerId: "user_abc", kind: "chat", authorityGeneration: 1 })!;
    expect(chat).not.toHaveProperty("terminalIncarnation");
  });

  it.each<[string, Record<string, unknown>]>([
    ["a traversal owner id", { ownerId: "../user" }],
    ["a runtime id with a space", { runtimeId: "vps: x" }],
    ["an owner id too long for the contract", { ownerId: "U".repeat(129) }],
    ["a non-uuid scope id", { scopeId: "scope-1" }],
    ["an unshareable kind", { kind: "app" }],
    ["a zero generation", { authorityGeneration: 0 }],
    ["a fractional generation", { authorityGeneration: 1.5 }],
    ["an incarnation on a chat", { kind: "chat" }],
  ])("refuses %s and opens nothing", (_name, change) => {
    const openTab = vi.fn();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const unbind = studioHost.bind({ openTab, openSettings: vi.fn() });
    try {
      expect(openStudioShared({ ...LOCATOR, ...change } as StudioSharedLocator)).toBe(false);
    } finally { unbind(); warn.mockRestore(); }
    expect(openTab).not.toHaveBeenCalled();
  });

  it("reads no locator from a foreign ref or a shared ref the directory would refuse", () => {
    expect(studioSharedLocator({ kind: "builtin", computerId: "local", path: "__inbox__" })).toBeNull();
    expect(studioSharedLocator(null)).toBeNull();
    // The contract allows generation 0 and SafeId owners with '.' or ':'; a directory locator does not.
    expect(studioSharedLocator({ ...SHARED_REF, authorityGeneration: 0 })).toBeNull();
    expect(studioSharedLocator({ ...SHARED_REF, ownerId: "user:x" })).toBeNull();
    expect(studioSharedLocator({ ...SHARED_REF, resourceKind: "chat" })).toBeNull(); // an incarnation on a chat
  });
});

describe("mergeStudioSharedRef (one tab per scope)", () => {
  it("a newer generation replaces the tab's ref in place and keeps an established incarnation", () => {
    const next = { ...SHARED_REF, authorityGeneration: 7, runtimeId: "owned-new" };
    delete (next as Partial<StudioSharedTabRef>).terminalIncarnation;
    expect(mergeStudioSharedRef(SHARED_REF, next)).toEqual({ ...next, terminalIncarnation: "inc_7f3a" });
    expect(mergeStudioSharedRef(SHARED_REF, { ...next, terminalIncarnation: "inc_new" }).terminalIncarnation).toBe("inc_new");
  });

  it("an older generation never rolls the tab back", () => {
    expect(mergeStudioSharedRef(SHARED_REF, { ...SHARED_REF, authorityGeneration: 2, runtimeId: "owned-old" })).toBe(SHARED_REF);
  });

  it("another scope is not merged", () => {
    const other = { ...SHARED_REF, scopeId: "0d3b5f7a-1c2e-4f6a-8b9c-0d1e2f3a4b5c", authorityGeneration: 9 };
    expect(mergeStudioSharedRef(SHARED_REF, other)).toBe(SHARED_REF);
  });
});

describe("shared window/os-view paths (Web windows, Electron native restore)", () => {
  it("encode the full ref reversibly", () => {
    const path = studioSharedPath(SHARED_REF)!;
    expect(path.startsWith("__shared__:")).toBe(true);
    expect(parseStudioSharedPath(path)).toEqual(SHARED_REF);
    const chat: StudioSharedTabRef = { kind: "shared", resourceKind: "chat", scopeId: SCOPE_ID, runtimeId: "owned-ab12", ownerId: "user_abc", authorityGeneration: 0 };
    expect(parseStudioSharedPath(studioSharedPath(chat)!)).toEqual(chat);
    for (const leaked of [ORG, "editor"]) expect(path).not.toContain(leaked);
  });

  it.each<[string, string]>([
    ["the bare built-in path", "__shared__"],
    ["another built-in", "__inbox__:kind=chat"],
    ["an unknown key", `${studioSharedPath(SHARED_REF)}&org=org_x`],
    ["a duplicate key", `${studioSharedPath(SHARED_REF)}&gen=9`],
    ["a non-decimal generation", studioSharedPath(SHARED_REF)!.replace("gen=4", "gen=0x4")],
    ["a negative generation", studioSharedPath(SHARED_REF)!.replace("gen=4", "gen=-1")],
    ["a non-uuid scope", studioSharedPath(SHARED_REF)!.replace(SCOPE_ID, "scope-1")],
    ["an unshareable kind", studioSharedPath(SHARED_REF)!.replace("kind=terminal", "kind=app")],
    ["a missing owner", studioSharedPath(SHARED_REF)!.replace(/&owner=[^&]*/, "")],
    ["an over-long path", `${studioSharedPath(SHARED_REF)}${"x".repeat(2048)}`],
  ])("refuses %s", (_name, path) => {
    expect(parseStudioSharedPath(path)).toBeNull();
  });
});

describe("the shared surface registration", () => {
  it("registers with the Studio builtins for kind 'shared' and belongs to the Team rail", () => {
    registerStudioBuiltins();
    expect(tabSurfaces.get("shared")?.component).toBe(StudioSharedSurface);
    // The builtin `__shared__` path is retired: nothing resolves it.
    expect(tabSurfaces.get("builtin:__shared__")).toBeUndefined();
    // A restored tab resolves to the Team rail, so activation re-selects the Team pane.
    expect(tabSurfaceMeta(SHARED_REF).railId).toBe("team");
  });
});

describe("verifyStudioSharedScope", () => {
  it("accepts the exact scope for the selected organization", () => {
    expect(verifyStudioSharedScope(read(), LOCATOR, ORG)).toMatchObject({ status: "ok", role: "editor", generation: 4 });
  });

  it.each<[string, Record<string, unknown>, string | null, string]>([
    ["another scope id", { id: "0d3b5f7a-1c2e-4f6a-8b9c-0d1e2f3a4b5c" }, ORG, "not_found"],
    ["another owner", { ownerId: "user_someoneelse" }, ORG, "not_found"],
    ["another kind", { kind: "chat" }, ORG, "not_found"],
    ["another organization", { organizationId: "org_other" }, ORG, "wrong_org"],
    ["no organization on the scope", { organizationId: undefined }, ORG, "wrong_org"],
    ["an older authority generation", { authorityGeneration: "3" }, ORG, "stale"],
    ["no read capability", { capabilities: { read: false, discuss: false, manageMembers: false, requestAi: false } }, ORG, "revoked"],
    ["a malformed body", { revision: "x" }, ORG, "not_found"],
  ])("refuses %s", (_name, change, organizationId, reason) => {
    expect(verifyStudioSharedScope(read(change), LOCATOR, organizationId)).toEqual({ status: "unavailable", reason });
  });

  it("refuses without a selected organization", () => {
    expect(verifyStudioSharedScope(read(), LOCATOR, null)).toEqual({ status: "unavailable", reason: "wrong_org" });
  });

  it("accepts a newer authority generation as a fresh resolution", () => {
    expect(verifyStudioSharedScope(read({ authorityGeneration: "9" }), LOCATOR, ORG)).toMatchObject({ status: "ok", generation: 9 });
  });

  // WS-11 (ENG-767): exact-runtime restore. The read must name the runtime its signed direct session reached; a bare
  // scope (no runtime) can't prove it and is refused.
  it("refuses a bare scope that names no runtime", () => {
    expect(verifyStudioSharedScope(scope(), LOCATOR, ORG)).toEqual({ status: "unavailable", reason: "not_found" });
    expect(verifyStudioSharedScope({ scope: scope() }, LOCATOR, ORG)).toEqual({ status: "unavailable", reason: "not_found" });
  });

  it("checks a read that names its runtime against the tab's runtime (logical forms agree)", () => {
    expect(verifyStudioSharedScope({ scope: scope(), runtimeId: LOCATOR.runtimeId }, LOCATOR, ORG)).toMatchObject({ status: "ok" });
    expect(verifyStudioSharedScope({ scope: scope(), runtimeId: "vps-0f9e8d7c-6b5a-4c3d-8e2f-1a0b9c8d7e6f" }, LOCATOR, ORG)).toMatchObject({ status: "ok" });
    expect(verifyStudioSharedScope({ scope: scope(), runtimeId: "owned-elsewhere" }, LOCATOR, ORG)).toEqual({ status: "unavailable", reason: "not_found" });
    expect(verifyStudioSharedScope({ scope: scope(), runtimeId: 42 }, LOCATOR, ORG)).toEqual({ status: "unavailable", reason: "not_found" });
  });
});

describe("createStudioSharedReauthorize", () => {
  it("reads the exact scope with an abortable signal and verifies it", async () => {
    const readScope = vi.fn(async () => read());
    const reauthorize = createStudioSharedReauthorize(readScope);
    const result = await reauthorize(LOCATOR, { organizationId: ORG, signal: new AbortController().signal });
    expect(result).toMatchObject({ status: "ok" });
    expect(readScope).toHaveBeenCalledWith(SCOPE_ID, expect.any(AbortSignal));
  });

  it("makes no request without a selected organization", async () => {
    const readScope = vi.fn(async () => read());
    const result = await createStudioSharedReauthorize(readScope)(LOCATOR, { organizationId: null, signal: new AbortController().signal });
    expect(result).toEqual({ status: "unavailable", reason: "wrong_org" });
    expect(readScope).not.toHaveBeenCalled();
  });

  it("maps a 10 s timeout to offline and aborts the request", async () => {
    vi.useFakeTimers();
    let seen: AbortSignal | null = null;
    const reauthorize = createStudioSharedReauthorize((_id, signal) => { seen = signal; return new Promise(() => undefined); });
    const pending = reauthorize(LOCATOR, { organizationId: ORG, signal: new AbortController().signal });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(seen!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toEqual({ status: "unavailable", reason: "offline" });
    expect(seen!.aborted).toBe(true);
  });

  it("forwards the caller's abort", async () => {
    const controller = new AbortController();
    let seen: AbortSignal | null = null;
    const pending = createStudioSharedReauthorize((_id, signal) => { seen = signal; return new Promise(() => undefined); })(LOCATOR, { organizationId: ORG, signal: controller.signal });
    controller.abort();
    await expect(pending).resolves.toEqual({ status: "unavailable", reason: "offline" });
    expect(seen!.aborted).toBe(true);
  });

  it.each<[string, unknown, string]>([
    ["an offline home", new CollaborationDirectError("host_offline"), "offline"],
    ["an unavailable home", new CollaborationDirectError("unavailable"), "offline"],
    ["a network failure", new TypeError("Failed to fetch"), "offline"],
    ["a refused home", new CollaborationDirectError("denied"), "revoked"],
    ["an unknown scope", new CollaborationDirectError("not_found"), "not_found"],
    ["a signed-out actor", new CollaborationDirectError("unauthenticated"), "unauthenticated"],
    ["a malformed response", new CollaborationDirectError("invalid_response"), "not_found"],
  ])("maps %s to %s, with no server detail", async (_name, error, reason) => {
    const result = await createStudioSharedReauthorize(async () => { throw error; })(LOCATOR, { organizationId: ORG, signal: new AbortController().signal });
    expect(result).toEqual({ status: "unavailable", reason });
  });
});

// ── The surface ────────────────────────────────────────────────────────────────────────────────────────────────────

const REF = studioSharedRef(LOCATOR)!;
const VERIFIED = verifyStudioSharedScope(read(), LOCATOR, ORG) as Extract<StudioSharedAccess, { status: "ok" }>;
const okAccess = (generation = 4): StudioSharedAccess => ({ status: "ok", role: "editor", generation, scope: VERIFIED.scope });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function makeHost(overrides: Partial<StudioSharedHost> = {}): StudioSharedHost & { reauthorize: ReturnType<typeof vi.fn> } {
  return {
    reauthorize: vi.fn(async () => okAccess()),
    activeOrganizationId: () => ORG,
    renderShared: (access, locator) => <div data-testid="resource">{`${locator.kind} ${access.status === "ok" ? access.role : ""} ${locator.terminalIncarnation ?? "-"}`}</div>,
    close: vi.fn(),
    ...overrides,
  } as StudioSharedHost & { reauthorize: ReturnType<typeof vi.fn> };
}

function mount(host: StudioSharedHost | null, ref: StudioTabRef = REF) {
  const view = (value: StudioSharedHost | null, tabRef: StudioTabRef) => (
    <StudioSharedContext.Provider value={value}><StudioSharedSurface tabId="tab-1" tabRef={tabRef} active /></StudioSharedContext.Provider>
  );
  const result = render(view(host, ref));
  return { ...result, update: (value: StudioSharedHost | null, tabRef: StudioTabRef = ref) => result.rerender(view(value, tabRef)) };
}

describe("StudioSharedSurface", () => {
  it("shows a loading state and nothing of the resource until reauthorization answers ok, out of session replay", async () => {
    const gate = deferred<StudioSharedAccess>();
    const host = makeHost({ reauthorize: vi.fn(() => gate.promise) });
    const { container } = mount(host);
    expect(screen.getByRole("status", { name: "Opening shared terminal" })).toBeInTheDocument();
    expect(screen.queryByTestId("resource")).toBeNull();
    expect(host.reauthorize).toHaveBeenCalledWith(LOCATOR, expect.objectContaining({ organizationId: ORG, signal: expect.any(AbortSignal) }));
    await act(async () => { gate.resolve(okAccess()); });
    // ENG-570: the terminal incarnation reaches the per-kind view.
    expect(screen.getByTestId("resource")).toHaveTextContent("terminal editor inc_7f3a");
    expect(container.querySelector(".ph-no-capture")).not.toBeNull();
  });

  it("says a kind's Studio view is coming when the host supplies no renderer", async () => {
    mount(makeHost({ renderShared: undefined }));
    expect(await screen.findByRole("region", { name: "Opening shared terminals in Studio is coming" })).toBeInTheDocument();
  });

  it("refuses without a selected organization and makes no request", () => {
    const host = makeHost({ activeOrganizationId: () => null });
    mount(host);
    expect(screen.getByRole("region", { name: "This shared item isn't available" })).toBeInTheDocument();
    expect(host.reauthorize).not.toHaveBeenCalled();
  });

  it("waits without a request while the host's organization is still loading, then authorizes once it is", async () => {
    const host = makeHost({ activeOrganizationId: () => null, organizationReady: () => false });
    const view = mount(host);
    expect(screen.getByRole("status", { name: "Opening shared terminal" })).toBeInTheDocument();
    expect(host.reauthorize).not.toHaveBeenCalled();
    view.update({ ...host, activeOrganizationId: () => ORG, organizationReady: () => true });
    expect(await screen.findByTestId("resource")).toBeInTheDocument();
  });

  it("re-authorizes, hiding the resource, when the selected organization changes", async () => {
    const host = makeHost();
    const view = mount(host);
    await screen.findByTestId("resource");
    const gate = deferred<StudioSharedAccess>();
    const next = makeHost({ activeOrganizationId: () => "org_beta", reauthorize: vi.fn(() => gate.promise) });
    view.update(next);
    expect(screen.queryByTestId("resource")).toBeNull();
    expect(next.reauthorize).toHaveBeenCalledWith(LOCATOR, expect.objectContaining({ organizationId: "org_beta" }));
    await act(async () => { gate.resolve({ status: "unavailable", reason: "wrong_org" }); });
    expect(screen.getByRole("region", { name: "This shared item isn't available" })).toBeInTheDocument();
  });

  it("keeps a newer generation in memory and re-authorizes on invalidation with it", async () => {
    let invalidate = () => undefined as void;
    const reauthorize = vi.fn(async () => okAccess(7));
    const host = makeHost({ reauthorize, subscribe: (_locator, onInvalidate) => { invalidate = onInvalidate; return () => undefined; } });
    mount(host);
    await screen.findByTestId("resource");
    await act(async () => { invalidate(); });
    await waitFor(() => expect(reauthorize).toHaveBeenCalledTimes(2));
    expect(reauthorize.mock.calls[1]![0]).toEqual({ ...LOCATOR, authorityGeneration: 7 });
  });

  it("refuses an older generation from the host as stale", async () => {
    mount(makeHost({ reauthorize: vi.fn(async () => okAccess(2)) }));
    expect(await screen.findByRole("region", { name: "This shared item isn't available" })).toBeInTheDocument();
    expect(screen.queryByTestId("resource")).toBeNull();
  });

  // WS-5 (ENG-767): a per-kind view that learns its access ended (stream says so, first load denied) calls
  // view.onUnavailable; the gate hides the view at once, re-authorizes, and a revoked answer is final.
  // Fault: a view reporting its end left on screen, or re-authorization never asked.
  it("a view's onUnavailable hides it, re-authorizes, and a revoked answer clears the tab for good", async () => {
    let report = () => undefined as void;
    const gate = deferred<StudioSharedAccess>();
    const reauthorize = vi.fn(async () => okAccess());
    const host = makeHost({ reauthorize, renderShared: (_access, _locator, view) => { report = () => view?.onUnavailable(); return <div data-testid="resource" />; } });
    mount(host);
    await screen.findByTestId("resource");
    reauthorize.mockImplementationOnce(() => gate.promise);
    act(() => { report(); });
    expect(screen.queryByTestId("resource")).toBeNull();
    expect(reauthorize).toHaveBeenCalledTimes(2);
    await act(async () => { gate.resolve({ status: "unavailable", reason: "revoked" }); });
    expect(await screen.findByRole("region", { name: "You no longer have access" })).toBeInTheDocument();
  });

  it("revocation clears the view, offers Close, and never re-authorizes again", async () => {
    let invalidate = () => undefined as void;
    const reauthorize = vi.fn(async () => okAccess());
    const host = makeHost({ reauthorize, subscribe: (_locator, onInvalidate) => { invalidate = onInvalidate; return () => undefined; } });
    const view = mount(host);
    await screen.findByTestId("resource");
    reauthorize.mockResolvedValueOnce({ status: "unavailable", reason: "revoked" });
    await act(async () => { invalidate(); });
    expect(await screen.findByRole("region", { name: "You no longer have access" })).toBeInTheDocument();
    expect(screen.queryByTestId("resource")).toBeNull();
    await act(async () => { invalidate(); });
    view.update({ ...host, activeOrganizationId: () => "org_beta" });
    expect(reauthorize).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Try now" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(host.close).toHaveBeenCalledWith("tab-1");
  });

  it("an offline owner shows the last verified role and availability with bounded retry", async () => {
    let invalidate = () => undefined as void;
    const reauthorize = vi.fn(async () => okAccess());
    const host = makeHost({ reauthorize, subscribe: (_locator, onInvalidate) => { invalidate = onInvalidate; return () => undefined; } });
    mount(host);
    await screen.findByTestId("resource");
    reauthorize.mockResolvedValue({ status: "unavailable", reason: "offline" });
    await act(async () => { invalidate(); });
    const card = await screen.findByRole("region", { name: "The owner's computer is offline" });
    expect(card).toHaveTextContent(/Last seen/);
    expect(card).toHaveTextContent(/Your last verified role was Editor/);
    expect(screen.queryByTestId("resource")).toBeNull();
    expect(card.closest("[data-availability='offline']")).not.toBeNull();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      fireEvent.click(await screen.findByRole("button", { name: "Try now" }));
      await waitFor(() => expect(reauthorize).toHaveBeenCalledTimes(3 + attempt));
    }
    await screen.findByRole("region", { name: "The owner's computer is offline" });
    expect(screen.queryByRole("button", { name: "Try now" })).toBeNull();
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  it("renders scoped offline presentation only after the current check reports offline", async () => {
    const gate = deferred<StudioSharedAccess>();
    const onMessageOwner = vi.fn();
    const offlinePresentation = vi.fn(() => ({ ownerName: "Riley Hart", computerName: "Studio VM", onMessageOwner,
      items: [{ scopeId: SCOPE_ID, title: "Deploy", kind: "terminal" as const, role: "viewer" as const }] }));
    const host = makeHost({ reauthorize: vi.fn(() => gate.promise), offlinePresentation });
    const view = mount(host);
    expect(offlinePresentation).not.toHaveBeenCalled();
    await act(async () => { gate.resolve({ status: "unavailable", reason: "offline" }); });
    expect(offlinePresentation).toHaveBeenCalledWith(LOCATOR, ORG);
    expect(await screen.findByRole("region", { name: "Riley Hart · Studio VM is offline" })).toBeInTheDocument();
    expect(screen.getByText("Deploy")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Message Riley Hart" }));
    expect(onMessageOwner).toHaveBeenCalledOnce();
    const next = deferred<StudioSharedAccess>();
    view.update({ ...host, reauthorize: () => next.promise });
    expect(screen.queryByText("Deploy")).toBeNull();
    expect(screen.queryByRole("button", { name: "Message Riley Hart" })).toBeNull();
  });

  it("names the verified owner without guessing the computer label or promising future access", async () => {
    const host = makeHost({
      reauthorize: vi.fn(async () => ({ status: "unavailable", reason: "offline" })),
      offlinePresentation: () => ({ ownerName: "Riley Hart" }),
    });
    mount(host);
    const card = await screen.findByRole("region", { name: "Riley Hart’s computer is offline" });
    expect(card).toHaveTextContent("Going offline doesn’t remove shared items or change your role.");
    expect(screen.queryByRole("button", { name: "Message Riley Hart" })).toBeNull();
  });

  it("clears the previously verified role and availability on an organization switch", async () => {
    const reauthorize = vi.fn(async () => okAccess());
    const host = makeHost({ reauthorize });
    const view = mount(host);
    await screen.findByTestId("resource");
    reauthorize.mockResolvedValue({ status: "unavailable", reason: "offline" });
    view.update({ ...host, activeOrganizationId: () => "org_beta" });
    const card = await screen.findByRole("region", { name: "The owner's computer is offline" });
    expect(card).not.toHaveTextContent(/Last seen|Last available|Editor/);
    expect(screen.queryByTestId("resource")).toBeNull();
  });

  it("does not reuse a prior good answer on returning to that organization", async () => {
    const host = makeHost();
    const view = mount(host);
    await screen.findByTestId("resource");
    const gate = deferred<StudioSharedAccess>();
    host.reauthorize.mockImplementation(() => gate.promise);
    view.update({ ...host, activeOrganizationId: () => "org_beta" });
    view.update(host);
    expect(screen.queryByTestId("resource")).toBeNull();
    expect(screen.getByRole("status", { name: "Opening shared terminal" })).toBeInTheDocument();
    await act(async () => { gate.resolve({ status: "unavailable", reason: "offline" }); });
    expect(await screen.findByRole("region", { name: "The owner's computer is offline" })).not.toHaveTextContent(/Last seen|Editor/);
  });

  it("clears the previous answer immediately when the same organization gets a new signed client", async () => {
    const host = makeHost();
    const view = mount(host);
    await screen.findByTestId("resource");
    const gate = deferred<StudioSharedAccess>();
    view.update({ ...host, reauthorize: () => gate.promise });
    expect(screen.queryByTestId("resource")).toBeNull();
    expect(screen.getByRole("status", { name: "Opening shared terminal" })).toBeInTheDocument();
    await act(async () => { gate.resolve({ status: "unavailable", reason: "offline" }); });
    expect(await screen.findByRole("region", { name: "The owner's computer is offline" })).not.toHaveTextContent(/Last seen|Editor/);
  });

  it.each(["not_found", "unauthenticated", "wrong_org", "stale"] as const)("%s shows the generic unavailable state", async (reason) => {
    mount(makeHost({ reauthorize: vi.fn(async () => ({ status: "unavailable" as const, reason })) }));
    expect(await screen.findByRole("region", { name: "This shared item isn't available" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try now" })).toBeNull();
  });

  it("never shows a host error's message", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      mount(makeHost({ reauthorize: vi.fn(async () => { throw new Error("postgres at 10.0.0.4 refused"); }) }));
      expect(await screen.findByRole("region", { name: "The owner's computer is offline" })).toBeInTheDocument();
      expect(document.body).not.toHaveTextContent("postgres");
    } finally { warn.mockRestore(); }
  });

  it("pending renders the host's invitation, or a generic wait without one", async () => {
    const preview = { kind: "invitation" };
    const pending = vi.fn(async () => ({ status: "pending" as const, preview }));
    const view = mount(makeHost({ reauthorize: pending, renderInvitation: (value, locator) => <div>{`invite ${(value as typeof preview).kind} ${locator.kind}`}</div> }));
    expect(await screen.findByText("invite invitation terminal")).toBeInTheDocument();
    view.unmount();
    mount(makeHost({ reauthorize: pending }));
    expect(await screen.findByRole("region", { name: "Waiting for you to accept" })).toBeInTheDocument();
    expect(screen.queryByTestId("resource")).toBeNull();
  });

  it("a locator change starts over: no access carried across items", async () => {
    const host = makeHost();
    const view = mount(host);
    await screen.findByTestId("resource");
    const gate = deferred<StudioSharedAccess>();
    host.reauthorize.mockImplementation(() => gate.promise);
    const other = studioSharedRef({ ...LOCATOR, scopeId: "0d3b5f7a-1c2e-4f6a-8b9c-0d1e2f3a4b5c" })!;
    view.update(host, other);
    expect(screen.queryByTestId("resource")).toBeNull();
    expect(screen.getByRole("status", { name: "Opening shared terminal" })).toBeInTheDocument();
  });

  it("outside Studio, or with no locator, says where shared items open", () => {
    mount(null);
    expect(screen.getByRole("region", { name: "Open this shared item in Studio" })).toBeInTheDocument();
    cleanup();
    mount(makeHost(), { kind: "builtin", computerId: "local", path: "__shared__" });
    expect(screen.getByRole("region", { name: "This shared item isn't available" })).toBeInTheDocument();
  });

  it("a newer generation on the same tab re-authorizes with it", async () => {
    const host = makeHost();
    const view = mount(host);
    await screen.findByTestId("resource");
    view.update(host, { ...REF, authorityGeneration: 6 } as StudioTabRef);
    await waitFor(() => expect(host.reauthorize).toHaveBeenCalledTimes(2));
    expect(host.reauthorize.mock.calls[1]![0]).toEqual({ ...LOCATOR, authorityGeneration: 6 });
  });

  it("ENG-570: the view's bound incarnation flows back to the host for this tab; an incarnation change alone does not re-check", async () => {
    const bindTerminalIncarnation = vi.fn();
    const host = makeHost({
      bindTerminalIncarnation,
      renderShared: (_access, locator, view) => (
        <button type="button" data-testid="resource" onClick={() => view?.onTerminalBound("inc_9b2c")}>{locator.terminalIncarnation ?? "-"}</button>
      ),
    });
    const ref = mount(host);
    fireEvent.click(await screen.findByTestId("resource"));
    expect(bindTerminalIncarnation).toHaveBeenCalledWith("tab-1", "inc_9b2c");
    // The host writes it into the tab's ref; the mounted view keeps its access and sees the new incarnation.
    ref.update(host, { ...REF, terminalIncarnation: "inc_9b2c" } as StudioTabRef);
    expect(await screen.findByText("inc_9b2c")).toBeInTheDocument();
    expect(host.reauthorize).toHaveBeenCalledTimes(1);
  });

  it("ENG-570: an invalid or unchanged incarnation is not reported", async () => {
    const bindTerminalIncarnation = vi.fn();
    mount(makeHost({
      bindTerminalIncarnation,
      renderShared: (_access, _locator, view) => (
        <><button type="button" onClick={() => view?.onTerminalBound("bad id!")}>bad</button><button type="button" onClick={() => view?.onTerminalBound("inc_7f3a")}>same</button></>
      ),
    }));
    fireEvent.click(await screen.findByRole("button", { name: "bad" }));
    fireEvent.click(screen.getByRole("button", { name: "same" }));
    expect(bindTerminalIncarnation).not.toHaveBeenCalled();
  });
});
