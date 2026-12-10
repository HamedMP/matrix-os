// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { StoreInstallJobSchema, StoreInstallPlanSchema, StoreInstalledPageSchema, type StoreInstallJob, type StoreInstalledPage, type StoreListingView } from "../../../packages/contracts/src/store/index.js";
import { InstallDialog } from "../../../packages/ui/src/store/InstallDialog.js";
import { createStoreClient, StoreRequestError, type StorePort } from "../../../packages/ui/src/store/store-port.js";
import { useBackgroundInstalls } from "../../../packages/ui/src/store/use-background-installs.js";

// Codex r4 P1-15. Outcome: an install whose status can no longer be read ends in a state the owner
// can act on, and the Store stops asking the gateway about it.
// Faults detected: an expired job (`not_found`) polled forever by the dialog or by the page after
// Hide; an app that did install shown as still installing; an outage retried at a fixed rate with
// no end.

const JOB_ID = "33333333-3333-4333-8333-333333333333";
const LISTING_ID = "pub1:notes";
const listing: StoreListingView = {
  id: LISTING_ID, slug: "notes", kind: "app", name: "Notes", tagline: "Notes", description: "Notes app", category: "work",
  icon: { type: "system", slug: "app" }, creator: { kind: "person", name: "x" }, firstParty: false, version: "1.0.0", rating: { average: 0, count: 0 },
  installCount: 0, worksWith: [], highlights: [], publishedAt: "2026-12-08T00:00:00.000Z", updatedAt: "2026-12-08T00:00:00.000Z", installed: false,
};
const plan = StoreInstallPlanSchema.parse({
  planId: "44444444-4444-4444-8444-444444444444", planRevision: 1, listingId: LISTING_ID, slug: "notes", name: "Notes", version: "1.0.0",
  computer: { name: "Maya's Matrix", version: "2026.12.1" }, integrations: [], permissions: [], firstParty: false, alreadyInstalled: false,
  org: null, incompatible: null, expiresAt: "2026-12-09T00:00:00.000Z",
});
const running: StoreInstallJob = StoreInstallJobSchema.parse({
  id: JOB_ID, listingId: LISTING_ID, name: "Notes", version: "1.0.0", firstParty: false, state: "downloading", stepsDone: 0, errorCode: null,
  failedStep: null, launchPath: null, limitedBy: [], revision: 1, updatedAt: "2026-12-08T00:00:00.000Z",
});
const finished: StoreInstallJob = { ...running, state: "installed", stepsDone: 5, launchPath: "apps/notes", revision: 2 };
const installedPage = (installed: boolean): StoreInstalledPage => StoreInstalledPageSchema.parse({
  items: installed ? [{ slug: "notes", listingId: LISTING_ID, name: "Notes", version: "1.0.0", creator: { kind: "person", name: "x" }, icon: { type: "system", slug: "app" }, worksWith: [], launchPath: "apps/notes", firstParty: false }] : [],
  nextCursor: null, computer: { name: "Maya's Matrix" },
});

/** The real Store client (its response parsing included) over a port the test controls. */
function harness(installJob: () => Promise<StoreInstallJob>, installed: () => Promise<StoreInstalledPage> = async () => installedPage(false)) {
  const calls: number[] = [];
  const port = {
    iconUrl: () => "", connect: async () => "connected" as const,
    installPlan: async () => plan, installStart: vi.fn(async () => running),
    installJob: vi.fn(async () => { calls.push(Date.now()); return installJob(); }),
    installed: vi.fn(installed),
  };
  return { port, calls, client: createStoreClient(port as unknown as StorePort) };
}
const gaps = (calls: number[], from: number) => calls.map((at, i) => at - (i === 0 ? from : calls[i - 1]!));
/** Runs timers up to `ms` ahead, one per act: React arms the next status check when an act ends. */
async function advance(ms: number) {
  const end = Date.now() + ms;
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  while (vi.getTimerCount() > 0 && Date.now() < end) await act(async () => { await vi.advanceTimersToNextTimerAsync(); });
}

async function startInstall(h: ReturnType<typeof harness>) {
  const props = { listing, client: h.client, port: h.port, inventory: [], refreshInventory: vi.fn(), onInstalled: vi.fn(), onOpen: vi.fn(), onClose: vi.fn() };
  render(<InstallDialog {...props} />);
  await advance(0);
  const dialog = screen.getByRole("dialog", { name: "Install Notes" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Allow and install" }));
  await advance(0);
  expect(within(dialog).getByRole("heading", { name: "Installing Notes" })).toBeTruthy();
  return { dialog, props, startedAt: Date.now() };
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("install status polling: the dialog", () => {
  it("stops asking about an expired job and shows the app as installed when it is on the computer", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const h = harness(async () => { throw new StoreRequestError("not_found"); }, async () => installedPage(true));
    const { dialog, props } = await startInstall(h);
    await advance(60_000);
    expect(h.port.installJob).toHaveBeenCalledTimes(1);
    expect(h.port.installed).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByRole("heading", { name: "Notes is installed" })).toBeTruthy();
    expect(within(dialog).getByText("On Maya's Matrix · version 1.0.0")).toBeTruthy();
    expect(props.onInstalled).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "Open Notes" }));
    expect(props.onOpen).toHaveBeenCalledWith("apps/notes", "Notes");
  });

  it("stops asking about an expired job and offers Try again when the app is not on the computer", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const h = harness(async () => { throw new StoreRequestError("not_found"); });
    const { dialog, props } = await startInstall(h);
    await advance(60_000);
    expect(h.port.installJob).toHaveBeenCalledTimes(1);
    expect(within(dialog).getByRole("heading", { name: /Notes didn't install/ })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(props.onInstalled).not.toHaveBeenCalled();
  });

  // Codex r9 P1-7. Outcome: "installed" is only said about an app that will stay.
  // Fault: a lost job was read as installed from the app being on the computer, while its
  // publication was still undecided and recovery could take the app back.
  it("a lost job whose app is not settled yet stays in progress, and ends as whatever the computer then says", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let pending = true;
    const h = harness(async () => { throw new StoreRequestError("not_found"); }, async () => {
      const page = installedPage(true);
      return pending ? { ...page, items: page.items.map(item => ({ ...item, pendingPublication: true as const })) } : page;
    });
    const { dialog, props } = await startInstall(h);
    await advance(5_000);
    expect(within(dialog).getByRole("heading", { name: "Installing Notes" })).toBeTruthy();
    expect(within(dialog).queryByRole("heading", { name: /is installed|didn't install/ })).toBeNull();
    expect(props.onInstalled).not.toHaveBeenCalled();
    pending = false;
    await advance(5_000);
    expect(within(dialog).getByRole("heading", { name: "Notes is installed" })).toBeTruthy();
    expect(props.onInstalled).toHaveBeenCalledTimes(1);
  });

  it("backs off while the status is unavailable, stops after a bounded number of tries, and resumes on Check again", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let outage = true;
    const h = harness(async () => { if (outage) throw new StoreRequestError("unavailable"); return finished; });
    const { dialog, props, startedAt } = await startInstall(h);
    await advance(10 * 60_000);
    expect(gaps(h.calls, startedAt)).toEqual([400, 800, 1600, 3200, 6400, 6400]);
    expect(within(dialog).getByText("Can't check on this install right now. It may still be running.")).toBeTruthy();
    // Not an install failure: nothing claims the app did not install.
    expect(within(dialog).queryByRole("heading", { name: /didn't install/ })).toBeNull();
    outage = false;
    fireEvent.click(within(dialog).getByRole("button", { name: "Check again" }));
    await advance(400);
    expect(within(dialog).getByRole("heading", { name: /Notes is installed/ })).toBeTruthy();
    expect(props.onInstalled).toHaveBeenCalledTimes(1);
  });

  it("a status that comes back after a failure returns to the normal pace", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const answers: (() => Promise<StoreInstallJob>)[] = [
      async () => { throw new StoreRequestError("offline"); }, async () => { throw new StoreRequestError("offline"); },
      async () => ({ ...running, state: "verifying", stepsDone: 1, revision: 2 }), async () => ({ ...running, state: "staging", stepsDone: 2, revision: 3 }),
      async () => finished,
    ];
    const h = harness(() => answers.shift()!());
    const { dialog, startedAt } = await startInstall(h);
    await advance(60_000);
    expect(gaps(h.calls, startedAt)).toEqual([400, 800, 1600, 400, 400]);
    expect(within(dialog).getByRole("heading", { name: /Notes is installed/ })).toBeTruthy();
  });
});

describe("install status polling: the page, after Hide", () => {
  it("stops following an expired job and still reports the app once it is on the computer", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const answers: (() => Promise<StoreInstallJob>)[] = [async () => running];
    const h = harness(() => (answers.shift() ?? (async () => { throw new StoreRequestError("not_found"); }))(), async () => installedPage(true));
    const onInstalled = vi.fn();
    const hook = renderHook(() => useBackgroundInstalls(h.client, onInstalled));
    act(() => hook.result.current(JOB_ID));
    await advance(10 * 60_000);
    expect(h.port.installJob).toHaveBeenCalledTimes(2);
    expect(h.port.installed).toHaveBeenCalledTimes(1);
    expect(onInstalled).toHaveBeenCalledTimes(1);
    expect(onInstalled.mock.calls[0]![0]).toMatchObject({ id: JOB_ID, listingId: LISTING_ID, state: "installed", launchPath: "apps/notes" });
  });

  it("stops following an expired job that left nothing installed, without reporting an install", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const h = harness(async () => { throw new StoreRequestError("not_found"); });
    const onInstalled = vi.fn();
    const hook = renderHook(() => useBackgroundInstalls(h.client, onInstalled));
    act(() => hook.result.current(JOB_ID));
    await advance(10 * 60_000);
    expect(h.port.installJob).toHaveBeenCalledTimes(1);
    expect(onInstalled).not.toHaveBeenCalled();
  });

  // Codex r9 P1-7, and its remainder in r10. Outcome: after Hide, Get still turns into Open when
  // an install whose job the gateway lost is settled later. Fault: the follower asked the
  // computer once, was told the app is not settled yet, and stopped following: nothing was ever
  // reported, whatever the computer decided afterwards.
  const pendingPage = (): StoreInstalledPage => ({ ...installedPage(true), items: installedPage(true).items.map(item => ({ ...item, pendingPublication: true as const })) });
  const lostAfterOneAnswer = () => {
    const answers: (() => Promise<StoreInstallJob>)[] = [async () => running];
    return () => (answers.shift() ?? (async () => { throw new StoreRequestError("not_found"); }))();
  };

  it("a lost job whose app is not settled yet is followed, not reported, until the computer settles it as installed", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const pages = [pendingPage(), pendingPage()];
    const h = harness(lostAfterOneAnswer(), async () => pages.shift() ?? installedPage(true));
    const onInstalled = vi.fn();
    const hook = renderHook(() => useBackgroundInstalls(h.client, onInstalled));
    act(() => hook.result.current(JOB_ID));
    await advance(10 * 60_000);
    expect(h.port.installed).toHaveBeenCalledTimes(3);
    expect(onInstalled).toHaveBeenCalledTimes(1);
    expect(onInstalled).toHaveBeenCalledWith(expect.objectContaining({ id: JOB_ID, state: "installed", launchPath: "apps/notes" }));
  });

  it("a lost job whose unsettled app is then taken back stops being followed, and no install is reported", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const pages = [pendingPage(), pendingPage()];
    const h = harness(lostAfterOneAnswer(), async () => pages.shift() ?? installedPage(false));
    const onInstalled = vi.fn();
    const hook = renderHook(() => useBackgroundInstalls(h.client, onInstalled));
    act(() => hook.result.current(JOB_ID));
    await advance(10 * 60_000);
    expect(h.port.installed).toHaveBeenCalledTimes(3);
    expect(onInstalled).not.toHaveBeenCalled();
  });

  // Fault (Codex r11, r9 P1-7 carry-over): one failed read of the installed list dropped the lost
  // job, so an install the computer then settled was never reported.
  it("a lost job is still followed when one read of the installed list fails, and reported once it settles", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const pages: (() => Promise<StoreInstalledPage>)[] = [async () => { throw new StoreRequestError("offline"); }];
    const h = harness(lostAfterOneAnswer(), () => (pages.shift() ?? (async () => installedPage(true)))());
    const onInstalled = vi.fn();
    const hook = renderHook(() => useBackgroundInstalls(h.client, onInstalled));
    act(() => hook.result.current(JOB_ID));
    await advance(10 * 60_000);
    expect(h.port.installed).toHaveBeenCalledTimes(2);
    expect(onInstalled).toHaveBeenCalledTimes(1);
    expect(onInstalled).toHaveBeenCalledWith(expect.objectContaining({ id: JOB_ID, state: "installed", launchPath: "apps/notes" }));
  });

  // Fault (Codex r12, r9 P1-7 carry-over): a job the gateway lost before the follower's first
  // status had only its id, so it was dropped without asking what is installed. The dialog hands
  // over the last status it read.
  it("a job lost before the follower's first status is settled from the status the dialog handed over", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const h = harness(async () => { throw new StoreRequestError("not_found"); }, async () => installedPage(true));
    const onInstalled = vi.fn();
    const hook = renderHook(() => useBackgroundInstalls(h.client, onInstalled));
    act(() => hook.result.current(JOB_ID, running));
    await advance(10 * 60_000);
    expect(onInstalled).toHaveBeenCalledTimes(1);
    expect(onInstalled).toHaveBeenCalledWith(expect.objectContaining({ id: JOB_ID, state: "installed", launchPath: "apps/notes" }));
  });

  // Fault (Codex r12 P3-2): with the job gone and the installed list unreadable, the follower
  // asked both endpoints for as long as the Store stayed open.
  it("stops following a lost job after a bounded number of unreadable installed lists", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const h = harness(lostAfterOneAnswer(), async () => { throw new StoreRequestError("offline"); });
    const onInstalled = vi.fn();
    const hook = renderHook(() => useBackgroundInstalls(h.client, onInstalled));
    act(() => hook.result.current(JOB_ID));
    await advance(30 * 60_000);
    const reads = vi.mocked(h.port.installed).mock.calls.length;
    await advance(30 * 60_000);
    expect(vi.mocked(h.port.installed).mock.calls.length).toBe(reads);
    expect(reads).toBeLessThanOrEqual(10);
    expect(onInstalled).not.toHaveBeenCalled();
  });

  it("backs off during an outage and gives up after a bounded number of tries", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const h = harness(async () => { throw new StoreRequestError("unavailable"); });
    const onInstalled = vi.fn();
    const hook = renderHook(() => useBackgroundInstalls(h.client, onInstalled));
    const startedAt = Date.now();
    act(() => hook.result.current(JOB_ID));
    await advance(60 * 60_000);
    expect(gaps(h.calls, startedAt)).toEqual([1000, 2000, 4000, 8000, 16_000, 16_000]);
    expect(onInstalled).not.toHaveBeenCalled();
  });

  it("keeps following a healthy install to the end", async () => {
    vi.useFakeTimers();
    const answers: (() => Promise<StoreInstallJob>)[] = [async () => running, async () => running, async () => finished];
    const h = harness(() => answers.shift()!());
    const onInstalled = vi.fn();
    const hook = renderHook(() => useBackgroundInstalls(h.client, onInstalled));
    const startedAt = Date.now();
    act(() => hook.result.current(JOB_ID));
    await advance(60_000);
    expect(gaps(h.calls, startedAt)).toEqual([1000, 1000, 1000]);
    expect(onInstalled).toHaveBeenCalledTimes(1);
    expect(h.port.installed).not.toHaveBeenCalled();
  });
});

// Codex r6 P1-7 remainder. Fault: an install the platform paused read as a failed download with a
// Try again that could only fail again.
describe("an install the Matrix Store paused", () => {
  it("says the Store is paused and offers Done, not Try again", async () => {
    vi.useFakeTimers();
    const paused: StoreInstallJob = { ...running, state: "failed", errorCode: "paused", failedStep: 0, revision: 2 };
    const h = harness(async () => paused);
    const { dialog } = await startInstall(h);
    await advance(5_000);
    expect(within(dialog).getByRole("heading", { name: "Notes didn't install · Nothing was changed on Maya's Matrix. The Matrix Store is paused right now. Try again later." })).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Try again" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Done" })).toBeTruthy();
  });
});

// Codex r10 (r9 P2-2 follow-up). Fault: a plan refused because the app changed since the Store read it
// said only "Changed elsewhere", with no word on what changed or what to do.
// Codex r11 P3-1: the same refusal comes for a plan that expired while the dialog was open, so the
// copy must not claim the app changed.
describe("an app that changed while the dialog planned it", () => {
  it("says the install needs a fresh check and plans again on Check again", async () => {
    vi.useFakeTimers();
    const h = harness(async () => finished);
    let refuse = true;
    h.port.installPlan = async () => { if (refuse) throw new StoreRequestError("conflict"); return plan; };
    render(<InstallDialog listing={listing} client={createStoreClient(h.port as unknown as StorePort)} port={h.port} inventory={[]} refreshInventory={vi.fn()} onInstalled={vi.fn()} onOpen={vi.fn()} onClose={vi.fn()} />);
    await advance(0);
    const dialog = screen.getByRole("dialog", { name: "Install Notes" });
    expect(within(dialog).getByRole("alert").textContent).toContain("Notes needs a fresh check before it installs. Check again to see what it asks for now.");
    refuse = false;
    fireEvent.click(within(dialog).getByRole("button", { name: "Check again" }));
    await advance(0);
    expect(within(dialog).getByRole("button", { name: "Allow and install" })).toBeTruthy();
  });
});

// Codex r8 P1-6: the dialog starts the install with where Get was pressed.
describe("the install start says where it came from", () => {
  it("sends the dialog's source with the start", async () => {
    vi.useFakeTimers();
    const h = harness(async () => finished);
    render(<InstallDialog listing={listing} source="search" client={h.client} port={h.port} inventory={[]} refreshInventory={vi.fn()} onInstalled={vi.fn()} onOpen={vi.fn()} onClose={vi.fn()} />);
    await advance(0);
    fireEvent.click(within(screen.getByRole("dialog", { name: "Install Notes" })).getByRole("button", { name: "Allow and install" }));
    await advance(0);
    expect(h.port.installStart).toHaveBeenCalledWith(expect.objectContaining({ type: "start", source: "search" }));
  });
});
