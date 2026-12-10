// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { OwnedComputerSummary } from "../../packages/contracts/src/index.js";
import { matrixComputerAvailabilityLabel, MatrixComputerListSchema } from "../../packages/contracts/src/index.js";
import { createOwnedComputersFetchTransport } from "../../shell/src/lib/owned-computers-transport";
import { OwnedComputersPanel } from "../../packages/ui/src/owned-computers/OwnedComputersPanel";
import {
  OWNED_COMPUTER_INSTALL_COMMAND,
  createOwnedComputersClient,
  ownedComputerLastSeenLabel,
  ownedComputerPlatformLabel,
  ownedComputerStatusLabel,
  ownedComputersAtLimit,
  type OwnedComputersTransport,
} from "../../packages/ui/src/owned-computers/owned-computers-model";

const ID_A = "4f7c2d1e-5a6b-4c3d-8e9f-0a1b2c3d4e5f";
const ID_B = "5f7c2d1e-5a6b-4c3d-8e9f-0a1b2c3d4e5f";
const ID_C = "6f7c2d1e-5a6b-4c3d-8e9f-0a1b2c3d4e5f";

function computer(overrides: Partial<OwnedComputerSummary> = {}): OwnedComputerSummary {
  return {
    machineId: ID_A,
    handle: "alice",
    runtimeSlot: "owned-0a1b2c3d",
    name: "Lab server",
    status: "online",
    lastSeenAt: new Date(Date.now() - 14 * 60_000).toISOString(),
    os: "Ubuntu 24.04",
    arch: "x86_64",
    agentVersion: "1.2.3",
    autoSecurityUpdates: true,
    backupsEnabled: false,
    ...overrides,
  };
}

function transport(computers: OwnedComputerSummary[]) {
  const t = {
    get: vi.fn<OwnedComputersTransport["get"]>(async () => ({ computers, limit: 3 })),
    patch: vi.fn<OwnedComputersTransport["patch"]>(async (_path, body) => ({ ...computers[0]!, ...(body as object) })),
    remove: vi.fn<OwnedComputersTransport["remove"]>(async () => undefined),
  };
  return t;
}

beforeAll(() => {
  // jsdom lacks the native dialog modal API used by the shared Dialog.
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

// Figma 3g.8 header has only Add computer; host choice and refresh are items of one overflow menu.
async function chooseMore(item: "Choose host computer" | "Refresh") {
  fireEvent.keyDown(await screen.findByRole("button", { name: "More computer actions" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
}

// Figma 3g.8: a row's chevron opens that computer's view, where Rename and Remove live.
async function openComputer(name: string) {
  fireEvent.click(await screen.findByRole("button", { name: `Open ${name}` }));
}

async function startRename(from: string, to: string) {
  await openComputer(from);
  fireEvent.click(await screen.findByRole("button", { name: `Rename ${from}` }));
  fireEvent.change(screen.getByRole("textbox", { name: "Computer name" }), { target: { value: to } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
}

describe("owned computers model", () => {
  const now = new Date("2026-11-22T10:00:00.000Z");
  it("derives status, last seen and platform labels", () => {
    expect(ownedComputerStatusLabel("online")).toBe("Online");
    expect(ownedComputerStatusLabel("offline")).toBe("Offline");
    expect(ownedComputerStatusLabel("enrolling")).toBe("Connecting");
    expect(ownedComputerLastSeenLabel(null, now)).toBe("Not connected yet");
    expect(ownedComputerLastSeenLabel("2026-11-22T09:59:40.000Z", now)).toBe("Last seen just now");
    expect(ownedComputerLastSeenLabel("2026-11-22T09:46:00.000Z", now)).toBe("Last seen 14 min ago");
    expect(ownedComputerLastSeenLabel("2026-11-22T07:00:00.000Z", now)).toBe("Last seen 3 h ago");
    expect(ownedComputerLastSeenLabel("2026-11-20T10:00:00.000Z", now)).toBe("Last seen 2 days ago");
    expect(ownedComputerPlatformLabel(computer())).toBe("Ubuntu 24.04 · x86_64 · v1.2.3");
  });

  it("installs with the published server installer that accepts --connect", () => {
    expect(OWNED_COMPUTER_INSTALL_COMMAND).toBe("curl -fsSL https://matrix-os.com/install-server.sh | sudo bash -s -- --connect");
  });

  it("reports the limit and rejects malformed server data", async () => {
    expect(ownedComputersAtLimit({ computers: [computer(), computer({ machineId: ID_B }), computer({ machineId: ID_C })], limit: 3 })).toBe(true);
    expect(ownedComputersAtLimit({ computers: [computer()], limit: 3 })).toBe(false);
    const bad = transport([]);
    bad.get.mockResolvedValue({ computers: [{ machineId: "x" }], limit: 3 });
    await expect(createOwnedComputersClient(bad).list()).rejects.toThrow();
    await expect(createOwnedComputersClient(bad).remove("../etc")).rejects.toThrow();
    expect(bad.remove).not.toHaveBeenCalled();
  });

  it("labels an unreachable owned computer as offline in the computer switcher", () => {
    expect(matrixComputerAvailabilityLabel({ kind: "owned", availability: "unavailable" })).toBe("Offline");
    expect(matrixComputerAvailabilityLabel({ kind: "owned", availability: "starting" })).toBe("Connecting");
    expect(matrixComputerAvailabilityLabel({ kind: "customer", availability: "unavailable" })).toBe("Unavailable");
    const list = MatrixComputerListSchema.parse({
      items: [{ handle: "alice", runtimeSlot: "owned-0a1b2c3d", label: "Own Computer", availability: "unavailable", kind: "owned", gatewayPath: "/vm/alice?runtime=owned-0a1b2c3d", capabilities: [] }],
      hasMore: false, limit: 20, selectedSlot: null,
    });
    expect(list.items[0]?.kind).toBe("owned");
  });
});

describe("OwnedComputersPanel", () => {
  it("elects the named online computer from Settings and preserves the existing host", async () => {
    const devices = [computer(), computer({ machineId: ID_B, name: "Old laptop", status: "offline" })];
    const api = transport(devices);
    const originalGet = api.get;
    const election = { machineId: ID_A, name: "Lab server", runtimeSlot: devices[0]!.runtimeSlot,
      status: "online", path: "/vm/alice/~runtime/" + devices[0]!.runtimeSlot + "/" };
    const get = vi.fn(async (path: string) => path === "/api/auth/workspace-host"
      ? { host: null, setupUrl: "/connect?host=1" } : originalGet(path));
    const put = vi.fn(async () => ({ host: election, setupUrl: "/connect?host=1" }));
    render(<OwnedComputersPanel scope="owner" transport={{ ...api, get, put }} />);
    await chooseMore("Choose host computer");
    await screen.findByText("Choose the host");
    const make = await screen.findByRole("button", { name: "Make Lab server host" });
    expect(screen.queryByRole("button", { name: "Make Old laptop host" })).toBeNull();
    fireEvent.click(make);
    expect(put).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Use this computer" }));
    await screen.findByText("Host", { selector: "span" });
    expect(put).toHaveBeenCalledWith("/api/auth/workspace-host", { machineId: ID_A });
    expect(screen.queryByRole("button", { name: "Make Lab server host" })).toBeNull();
  });

  it("offers the browser election link only on the enrolled Web transport", async () => {
    const get = async (path: string) => path.endsWith("workspace-host")
      ? { host: null, setupUrl: "/connect?host=1" } : { computers: [computer()], limit: 3 };
    const native = render(<OwnedComputersPanel scope="offline-client" transport={{ ...transport([computer()]), get }} />);
    await chooseMore("Choose host computer");
    await screen.findByRole("list", { name: "Host computers" });
    expect(screen.queryByRole("link", { name: "Sign in to choose your host" })).toBeNull();
    native.unmount();
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async path => Response.json(await get(String(path))));
    render(<OwnedComputersPanel scope="enrolled" transport={createOwnedComputersFetchTransport(null)} />);
    await chooseMore("Choose host computer");
    const link = await screen.findByRole("link", { name: "Sign in to choose your host" });
    expect(link.getAttribute("href")).toBe("/connect?host=1");
    expect(fetcher.mock.calls.every(([, options]) => options?.method === "GET")).toBe(true);
  });

  it("explains why a workspace already on Matrix cloud cannot elect another host", async () => {
    const api = transport([computer()]);
    const get = async (path: string) => path === "/api/auth/workspace-host"
      ? { host: null, setupUrl: "/connect?host=1" } : api.get(path);
    const put = vi.fn(async () => { throw Object.assign(new Error("Conflict"), { httpStatus: 409, detail: "workspace_on_cloud" }); });
    render(<OwnedComputersPanel scope="owner" transport={{ ...api, get, put }} />);
    await chooseMore("Choose host computer");
    fireEvent.click(await screen.findByRole("button", { name: "Make Lab server host" }));
    fireEvent.click(await screen.findByRole("button", { name: "Use this computer" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Matrix cloud computer");
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
  });

  it("lists computers with status, last seen and platform", async () => {
    render(<OwnedComputersPanel scope="a" transport={transport([computer(), computer({ machineId: ID_B, name: "Old laptop", status: "offline" })])} />);
    const list = await screen.findByRole("list", { name: "Connected computers" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText("Lab server")).toBeTruthy();
    expect(within(rows[0]!).getByText("Connected")).toBeTruthy();
    expect(within(rows[0]!).getByText(/Last seen 14 min ago · Ubuntu 24.04 · x86_64 · v1.2.3/)).toBeTruthy();
    expect(within(rows[1]!).getByText("Offline")).toBeTruthy();
  });

  // Figma 3g.8 `3049:12637`: "Your computers" is one card of compact rows (mark, name, subtitle, Connected/Offline
  // pill) and the update note is said once. Fault: a separate stack of large cards repeating the note per computer.
  it("shows one Your computers card of compact rows with one update note", async () => {
    render(<OwnedComputersPanel scope="a" transport={transport([computer(), computer({ machineId: ID_B, name: "Old laptop", status: "offline" })])} />);
    expect(await screen.findByRole("heading", { name: "Your computers" })).toBeTruthy();
    const list = screen.getByRole("list", { name: "Connected computers" });
    expect(list.closest(".mx-settings-card")).not.toBeNull();
    const rows = within(list).getAllByRole("listitem");
    // Figma pill: status dot + monitor mark + label.
    const connected = within(rows[0]!).getByText("Connected", { selector: ".st-pill" });
    expect(connected.querySelector(".mx-computer-pill__dot")).not.toBeNull();
    expect(connected.querySelector(".mx-computer-pill__icon")).not.toBeNull();
    expect(within(rows[1]!).getByText("Offline", { selector: ".st-pill" })).toBeTruthy();
    expect(screen.queryByText(/of 3 used/)).toBeNull();
    // Lead 3g.8 nit: Figma's list has no update note; it lives in each computer's view.
    expect(screen.queryByText("To update this computer, run the install command on it again.")).toBeNull();
  });

  // Figma 3g.8: the hosted Main computer leads the same list as the owned ones (WS-15: it comes from runtime
  // inventory, not the capped owned-computers response). Fault: Main computer in a separate block above.
  it("puts the host's leading row first in the same list", async () => {
    render(<OwnedComputersPanel scope="a" transport={transport([computer()])} leadingRow={<li>Main computer row</li>} />);
    const list = await screen.findByRole("list", { name: "Connected computers" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows[0]!.textContent).toBe("Main computer row");
    expect(within(rows[1]!).getByText("Lab server")).toBeTruthy();
  });

  // Orchestrator 3g.8: every row has the Figma chevron; Rename and Remove moved off the rows into the computer's view.
  it("opens a computer's view from the row chevron, with facts, Rename, Remove and Back", async () => {
    render(<OwnedComputersPanel scope="a" transport={transport([computer(), computer({ machineId: ID_B, name: "Old laptop", status: "offline" })])} />);
    const list = await screen.findByRole("list", { name: "Connected computers" });
    expect(within(list).queryByRole("button", { name: /^(Rename|Remove) / })).toBeNull();
    await openComputer("Lab server");
    expect(screen.queryByRole("list", { name: "Connected computers" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Lab server" })).toBeTruthy();
    expect(screen.getByText("Ubuntu 24.04 · x86_64 · v1.2.3")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rename Lab server" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove Lab server" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "← Computers" }));
    expect(await screen.findByRole("list", { name: "Connected computers" })).toBeTruthy();
  });

  it("renames inline and saves through the transport", async () => {
    const t = transport([computer()]);
    render(<OwnedComputersPanel scope="a" transport={t} />);
    await openComputer("Lab server");
    fireEvent.click(await screen.findByRole("button", { name: "Rename Lab server" }));
    const input = screen.getByRole("textbox", { name: "Computer name" });
    fireEvent.change(input, { target: { value: "Garage box" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Garage box");
    expect(t.patch).toHaveBeenCalledWith(`/api/auth/owned-computers/${ID_A}`, { name: "Garage box" });
  });

  it("offers no updates or backups switch until those jobs exist, and says how to update (ENG-633, ENG-634)", async () => {
    render(<OwnedComputersPanel scope="a" transport={transport([computer()])} />);
    await screen.findByText("Lab server");
    expect(screen.queryAllByRole("switch")).toEqual([]);
    await openComputer("Lab server");
    expect(screen.queryAllByRole("switch")).toEqual([]);
    expect(screen.getByText("To update this computer, run the install command on it again.")).toBeTruthy();
  });

  it("removes a computer only after confirmation and server success", async () => {
    const t = transport([computer()]);
    render(<OwnedComputersPanel scope="a" transport={t} />);
    await openComputer("Lab server");
    fireEvent.click(await screen.findByRole("button", { name: "Remove Lab server" }));
    expect(screen.getByText(/Files and data stay on the machine itself/)).toBeTruthy();
    expect(t.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByText("Lab server")).toBeNull());
    expect(t.remove).toHaveBeenCalledWith(`/api/auth/owned-computers/${ID_A}`);
  });

  it("keeps Escape inside the remove confirmation so host Settings stays open", async () => {
    const t = transport([computer()]);
    const hostEscape = vi.fn();
    const onHostKey = (event: KeyboardEvent) => { if (event.key === "Escape") hostEscape(); };
    window.addEventListener("keydown", onHostKey);
    try {
      render(<OwnedComputersPanel scope="a" transport={t} />);
      await openComputer("Lab server");
      fireEvent.click(await screen.findByRole("button", { name: "Remove Lab server" }));
      fireEvent.keyDown(screen.getByRole("button", { name: "Cancel" }), { key: "Escape" });
      expect(hostEscape).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(hostEscape).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("keydown", onHostKey);
    }
  });

  it("keeps the row and shows generic copy when removal fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const t = transport([computer()]);
    t.remove.mockRejectedValue(new Error("pg: relation owned_machine_links timeout"));
    render(<OwnedComputersPanel scope="a" transport={t} />);
    await openComputer("Lab server");
    fireEvent.click(await screen.findByRole("button", { name: "Remove Lab server" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "The computer could not be removed. It is still connected.");
    expect(screen.getByText("Lab server")).toBeTruthy();
    expect(screen.queryByText(/pg:/)).toBeNull();
  });

  it("shows an onboarding empty state with the install command", async () => {
    render(<OwnedComputersPanel scope="a" transport={transport([])} />);
    expect(await screen.findByRole("heading", { name: "Use your own computer, free" })).toBeTruthy();
    expect(screen.getByText(OWNED_COMPUTER_INSTALL_COMMAND)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy install command" })).toBeTruthy();
  });

  // Figma 3g.8 with paired nodes in the same list: Add offers installing Matrix on a computer or pairing
  // matrix-node; pairing stays possible when the owned limit is reached. Fault: node pairing had no way in.
  it("offers install or matrix-node pairing from one Add menu", async () => {
    const onPairNode = vi.fn();
    render(<OwnedComputersPanel scope="a" onPairNode={onPairNode}
      transport={transport([computer(), computer({ machineId: ID_B }), computer({ machineId: ID_C })])} />);
    const add = await screen.findByRole("button", { name: "Add computer" });
    expect((add as HTMLButtonElement).disabled).toBe(false);
    fireEvent.keyDown(add, { key: "Enter" });
    expect(screen.getByRole("menuitem", { name: "Install on a computer" }).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByRole("menuitem", { name: "Pair with matrix-node" }));
    await waitFor(() => expect(onPairNode).toHaveBeenCalled());
  });

  it("disables adding at the limit and explains why", async () => {
    render(<OwnedComputersPanel scope="a" transport={transport([computer(), computer({ machineId: ID_B }), computer({ machineId: ID_C })])} />);
    const add = await screen.findByRole("button", { name: "Add computer" });
    expect((add as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/You can connect up to 3 of your own computers/)).toBeTruthy();
  });

  it("shows the install command when adding below the limit", async () => {
    render(<OwnedComputersPanel scope="a" transport={transport([computer()])} />);
    fireEvent.click(await screen.findByRole("button", { name: "Add computer" }));
    expect(screen.getByText(OWNED_COMPUTER_INSTALL_COMMAND)).toBeTruthy();
  });

  it("offers a retry when the list cannot load", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const t = transport([computer()]);
    t.get.mockRejectedValueOnce(new Error("down"));
    render(<OwnedComputersPanel scope="a" transport={t} />);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Lab server")).toBeTruthy();
  });

  it("keeps other rows usable while one update is pending and ignores a stale reply", async () => {
    const t = transport([computer(), computer({ machineId: ID_B, name: "Old laptop" })]);
    const replies: Array<(value: unknown) => void> = [];
    t.patch.mockImplementation(() => new Promise((resolve) => { replies.push(resolve); }));
    render(<OwnedComputersPanel scope="a" transport={t} />);
    await startRename("Lab server", "Garage box");
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "← Computers" }));
    await startRename("Old laptop", "Travel laptop");
    expect(replies).toHaveLength(2);
    replies[1]!(computer({ machineId: ID_B, name: "Travel laptop" }));
    expect(await screen.findByRole("heading", { name: "Travel laptop" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "← Computers" }));
    replies[0]!(computer({ name: "Garage box" }));
    await screen.findByText("Garage box");
    expect(screen.getByText("Travel laptop")).toBeTruthy();
  });

  it("does not apply a list load that overlaps a change, then refreshes once changes settle", async () => {
    const t = transport([computer()]);
    let resolvePatch: (value: unknown) => void = () => undefined;
    t.patch.mockImplementation(() => new Promise((resolve) => { resolvePatch = resolve; }));
    render(<OwnedComputersPanel scope="a" transport={t} />);
    await startRename("Lab server", "Garage box");
    // A refresh during the PATCH reads the name from before the change.
    t.get.mockResolvedValue({ computers: [computer()], limit: 3 });
    fireEvent.click(screen.getByRole("button", { name: "← Computers" }));
    await chooseMore("Refresh");
    await waitFor(() => expect(t.get).toHaveBeenCalledTimes(2));
    t.get.mockResolvedValue({ computers: [computer({ name: "Garage box" })], limit: 3 });
    resolvePatch(computer({ name: "Garage box" }));
    await screen.findByText("Garage box");
    await waitFor(() => expect(t.get).toHaveBeenCalledTimes(3));
    expect(screen.getByText("Garage box")).toBeTruthy();
  });

  it("never resurrects a removed computer from a load that started before the removal", async () => {
    const t = transport([computer()]);
    let resolveGet: (value: unknown) => void = () => undefined;
    render(<OwnedComputersPanel scope="a" transport={t} />);
    await screen.findByText("Lab server");
    t.get.mockImplementationOnce(() => new Promise((resolve) => { resolveGet = resolve; }));
    await chooseMore("Refresh");
    await openComputer("Lab server");
    fireEvent.click(screen.getByRole("button", { name: "Remove Lab server" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByText("Lab server")).toBeNull());
    t.get.mockResolvedValue({ computers: [], limit: 3 });
    const loadsBefore = t.get.mock.calls.length;
    resolveGet({ computers: [computer()], limit: 3 });
    await waitFor(() => expect(t.get.mock.calls.length).toBe(loadsBefore + 1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText("Lab server")).toBeNull();
  });

  it("keeps another computer's remove confirmation open when an earlier removal settles", async () => {
    const t = transport([computer(), computer({ machineId: ID_B, name: "Home desktop" })]);
    let settle: () => void = () => undefined;
    t.remove.mockImplementationOnce(() => new Promise<undefined>((resolve) => { settle = () => resolve(undefined); }));
    render(<OwnedComputersPanel scope="a" transport={t} />);
    await openComputer("Lab server");
    fireEvent.click(await screen.findByRole("button", { name: "Remove Lab server" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "← Computers" }));
    await openComputer("Home desktop");
    fireEvent.click(screen.getByRole("button", { name: "Remove Home desktop" }));
    expect(screen.getByRole("heading", { name: "Remove Home desktop?" })).toBeTruthy();
    settle();
    await waitFor(() => expect(t.remove).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(screen.getByRole("heading", { name: "Remove Home desktop?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "← Computers" }));
    await waitFor(() => expect(screen.queryByText("Lab server")).toBeNull());
  });

  it("tells the surface after a successful change so its other computer lists refresh", async () => {
    const t = transport([computer()]);
    const onChanged = vi.fn();
    render(<OwnedComputersPanel scope="a" transport={t} onChanged={onChanged} />);
    await startRename("Lab server", "Garage box");
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByRole("button", { name: /^Remove (Lab server|Garage box)$/ }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2));
  });

  it("does not report a failed change", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const t = transport([computer()]);
    t.patch.mockRejectedValue(new Error("down"));
    const onChanged = vi.fn();
    render(<OwnedComputersPanel scope="a" transport={t} onChanged={onChanged} />);
    await startRename("Lab server", "Garage box");
    await screen.findByRole("alert");
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("refreshes the list on an interval so status changes appear", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const t = transport([computer()]);
      render(<OwnedComputersPanel scope="a" transport={t} />);
      expect(await screen.findByText("Connected")).toBeTruthy();
      t.get.mockResolvedValue({ computers: [computer({ status: "offline" })], limit: 3 });
      await vi.advanceTimersByTimeAsync(31_000);
      expect(await screen.findByText("Offline")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes an abort signal to list loads", async () => {
    const t = transport([computer()]);
    const { unmount } = render(<OwnedComputersPanel scope="a" transport={t} />);
    await screen.findByText("Lab server");
    const signal = (t.get.mock.calls[0] as unknown[])[1] as { signal?: AbortSignal } | undefined;
    expect(signal?.signal).toBeInstanceOf(AbortSignal);
    unmount();
    expect(signal?.signal?.aborted).toBe(true);
  });
});

describe("owned computers settings availability", () => {
  it("manages computers on hosted and enrolled owned computers but not on standalone self-host", async () => {
    const { ownedComputersAvailability } = await import("../../packages/ui/src/owned-computers/owned-computers-model");
    expect(ownedComputersAvailability({ selfHosted: false, substrate: null })).toBe("manage");
    expect(ownedComputersAvailability({ selfHosted: true, substrate: "owned" })).toBe("manage");
    expect(ownedComputersAvailability({ selfHosted: true, substrate: null })).toBe("hosted-account");
  });
});

// Figma 3g.8 `3049:12637`: paired matrix-node machines are rows of the same "Your computers" card.
// Faults caught: nodes render as a separate block; a user with only nodes sees the "use your own computer"
// pitch as if they had none; a failed owned-computers read hides the nodes and the Main computer too.
describe("OwnedComputersPanel trailing rows", () => {
  const nodeRow = <li key="n1">old-thinkpad node row</li>;

  it("lists trailing rows after the owned computers in the same card", async () => {
    render(<OwnedComputersPanel scope="t1" transport={transport([computer()])} leadingRow={<li>Main computer row</li>} trailingRows={[nodeRow]} />);
    const list = await screen.findByRole("list", { name: "Connected computers" });
    expect(within(list).getAllByRole("listitem").map((row) => row.textContent?.includes("Lab server") ? "Lab server" : row.textContent))
      .toEqual(["Main computer row", "Lab server", "old-thinkpad node row"]);
  });

  it("with only nodes, shows one card and the outline Add instead of the empty pitch", async () => {
    render(<OwnedComputersPanel scope="t2" transport={transport([])} leadingRow={<li>Main computer row</li>} trailingRows={[nodeRow]} />);
    const list = await screen.findByRole("list", { name: "Connected computers" });
    expect(within(list).getAllByRole("listitem").map((row) => row.textContent)).toEqual(["Main computer row", "old-thinkpad node row"]);
    expect(screen.queryByText("Use your own computer, free")).toBeNull();
    expect(screen.getByRole("button", { name: "Add computer" })).toBeTruthy();
  });

  // Lead 3g.8 (QA 3c74c669e7): with the Main computer listed, an empty owned list adds no install pitch card; installing
  // stays behind Add computer (Figma keeps that flow on 87.1). Host choice and refresh live in one overflow menu.
  it("with only the Main computer, shows Add computer and no pitch; host and refresh sit in the overflow menu", async () => {
    render(<OwnedComputersPanel scope="t4" transport={transport([])} leadingRow={<li>Main computer row</li>} />);
    const list = await screen.findByRole("list", { name: "Connected computers" });
    expect(within(list).getAllByRole("listitem").map((row) => row.textContent)).toEqual(["Main computer row"]);
    expect(screen.queryByText("Use your own computer, free")).toBeNull();
    expect(screen.getByRole("button", { name: "Add computer" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Host computer" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
    await chooseMore("Refresh");
  });

  it("keeps the empty pitch when there are no nodes either", async () => {
    render(<OwnedComputersPanel scope="t3" transport={transport([])} trailingRows={[]} />);
    expect(await screen.findByText("Use your own computer, free")).toBeTruthy();
  });

  it("keeps the Main computer and node rows when the owned computers can't be read", async () => {
    const failing = { ...transport([]), get: vi.fn<OwnedComputersTransport["get"]>(async () => { throw new Error("401"); }) };
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<OwnedComputersPanel scope="t4" transport={failing} leadingRow={<li>Main computer row</li>} trailingRows={[nodeRow]} />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    const list = screen.getByRole("list", { name: "Connected computers" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.slice(0, 2).map((row) => row.textContent)).toEqual(["Main computer row", "old-thinkpad node row"]);
    // Lead 3g.8 (QA 78d7d1c4ae): the header and its actions stay, the list stays full width, and the failure is a
    // row inside the card. Fault: header gone and the Main row shrunk to a narrow card above a bare error.
    expect(screen.getByRole("heading", { name: "Your computers" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add computer" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "More computer actions" })).toBeTruthy();
    expect(within(rows[2]!).getByRole("alert").textContent).toContain("could not be loaded");
    expect(within(rows[2]!).getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
