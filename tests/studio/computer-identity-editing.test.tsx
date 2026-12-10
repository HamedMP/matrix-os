// @vitest-environment jsdom
// Hamed 2026-12-10: computer icons must be editable (Figma section 89: Icon and color picker `3433:237374`, row menu
// "Icon and color…"), saved per computer on the platform and shown everywhere the mark appears. Faults caught: a
// saved identity is ignored; a stale picker overwrites a newer choice; This Mac shares one identity across devices;
// the picker offers values the store refuses; the row menu never reaches the picker.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  assignComputerIdentities, COMPUTER_ICONS, ComputerIdentityEditor, ComputerIdentityMarkButton, ComputerIdentityPicker, computerIdentityStore,
  ComputerTab, FIXTURE_COMPUTERS, registerStudioBuiltins, setComputerName, setComputerNameTheme, sidebarRowMenus, StudioSidebar, validateComputerName,
} from "@matrix-os/ui/studio";
import { COMPUTER_NAME_THEMES, defaultComputerName } from "@matrix-os/contracts/studio";
import { ComputeNodeRow } from "../../packages/ui/src/compute-onboarding/ComputeNodeRows.js";

// jsdom has no modal dialog API; the shared Dialog opens a native <dialog>.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); computerIdentityStore.reset(); computerIdentityStore.setKnown([]); });

/** A platform client; `named: false` acts like a platform from before computer names (no named operations). */
function fakeClient(items: Array<{ computerId: string; identity: unknown; name?: string | null; revision: number }> = [], options: { named?: boolean } = {}) {
  const echo = (input: { computerId: string; identity?: unknown; name?: unknown; baseRevision: number }) => {
    const before = items.find((item) => item.computerId === input.computerId);
    return { computerId: input.computerId, identity: input.identity !== undefined ? input.identity : (before?.identity ?? null),
      name: input.name !== undefined ? input.name : (before?.name ?? null), revision: input.baseRevision + 1 };
  };
  const set = vi.fn(async (input: { computerId: string; identity?: unknown; name?: unknown; baseRevision: number }) => echo(input));
  const legacySet = vi.fn(async (input: { computerId: string; identity: unknown; baseRevision: number }) => {
    const { name: _name, ...legacy } = echo(input);
    return legacy;
  });
  const legacyList = vi.fn(async () => ({ items: items.map(({ name: _name, ...legacy }) => legacy) }));
  const namedList = vi.fn(async () => ({ items: items.map((item) => ({ ...item, name: item.name ?? null })) }));
  let themeState = { theme: "plants", revision: 0 };
  const theme = {
    get: vi.fn(async () => themeState),
    set: vi.fn(async (input: { theme: string; baseRevision: number }) => {
      if (input.baseRevision !== themeState.revision) throw Object.assign(new Error("conflict"), { code: "conflict" });
      themeState = { theme: input.theme, revision: themeState.revision + 1 };
      return themeState;
    }),
  };
  const identity = { list: legacyList, set: legacySet, ...(options.named === false ? {} : { named: { list: namedList, set }, theme }) };
  return { set: options.named === false ? legacySet : set, legacySet, client: { computers: { identity } } };
}

describe("stored identities", () => {
  it("override the default and keep their color out of the defaults", () => {
    const stored = new Map([["computer:owned-a1", { color: "violet" as const, emoji: "🐙" }]]);
    const identities = assignComputerIdentities(["computer:primary", "computer:owned-a1"], stored);
    expect(identities.get("computer:owned-a1")).toEqual({ color: "violet", emoji: "🐙" });
    // Main computer's default violet is taken by the stored choice, so it moves on.
    expect(identities.get("computer:primary")?.color).not.toBe("violet");
  });

  it("save against the revision read, reload on conflict, and map This Mac to this device", async () => {
    const { client, set } = fakeClient([{ computerId: "computer:primary", identity: { color: "cyan", emoji: "🦊" }, name: null, revision: 3 }]);
    computerIdentityStore.bind(() => client, { deviceKey: "device:mac-abcdef12" });
    await act(async () => { await computerIdentityStore.refresh(); });
    expect(computerIdentityStore.stored(["computer:primary"]).get("computer:primary")).toEqual({ color: "cyan", emoji: "🦊" });
    expect(await computerIdentityStore.save("computer:primary", { identity: { color: "pink", icon: "server" } })).toEqual({ ok: true });
    expect(set).toHaveBeenLastCalledWith({ computerId: "computer:primary", identity: { color: "pink", icon: "server" }, baseRevision: 3 });
    expect(computerIdentityStore.stored(["computer:primary"]).get("computer:primary")).toEqual({ color: "pink", emoji: "🐇", icon: "server" });
    await computerIdentityStore.save("local", { identity: { color: "lime", emoji: "🐸" } });
    expect(set).toHaveBeenLastCalledWith({ computerId: "device:mac-abcdef12", identity: { color: "lime", emoji: "🐸" }, baseRevision: 0 });
    set.mockRejectedValueOnce(Object.assign(new Error("conflict"), { code: "conflict" }));
    expect(await computerIdentityStore.save("computer:primary", { identity: null })).toEqual({ ok: false, reason: "conflict" });
    expect(client.computers.identity.named!.list).toHaveBeenCalledTimes(2);
  });
});

describe("Icon and color picker", () => {
  it("offers Figma's colors, emoji and icons, and returns the choice, or null for Auto", () => {
    const onDone = vi.fn();
    const view = render(<ComputerIdentityPicker name="build-server" identity={{ color: "brown", emoji: "🐙" }} onDone={onDone} onClose={vi.fn()} />);
    const picker = screen.getByRole("dialog", { name: "Icon and color" });
    expect(within(picker).getAllByRole("radio", { name: /color$/ })).toHaveLength(8);
    expect(within(picker).getAllByRole("radio", { name: /^Emoji / })).toHaveLength(24);
    fireEvent.click(within(picker).getByRole("radio", { name: "Cyan color" }));
    fireEvent.click(within(picker).getByRole("radio", { name: "Emoji 🦊" }));
    fireEvent.click(within(picker).getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenLastCalledWith({ color: "cyan", emoji: "🦊" }, "build-server");
    fireEvent.click(within(picker).getByRole("tab", { name: "Icon" }));
    expect(within(picker).getAllByRole("radio", { name: /^Icon / })).toHaveLength(COMPUTER_ICONS.length);
    fireEvent.click(within(picker).getByRole("radio", { name: "Icon server" }));
    fireEvent.click(within(picker).getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenLastCalledWith({ color: "cyan", icon: "server" }, "build-server");
    fireEvent.click(within(picker).getByRole("button", { name: "Auto" }));
    expect(onDone).toHaveBeenLastCalledWith(null, "build-server");
    view.unmount();
  });
});

describe("row menu → picker → every mark", () => {
  it("opens from a computer row's 'Icon and color…' and updates the sidebar mark once saved", async () => {
    registerStudioBuiltins();
    const item = sidebarRowMenus.get("computer.identity");
    expect(item).toMatchObject({ rowKinds: ["computer"], label: "Icon and color…" });
    const { client, set } = fakeClient();
    const computers = FIXTURE_COMPUTERS.slice(0, 2);
    // This Mac (`local`) has no identity without this device's key, so its menu leaves the entry out.
    computerIdentityStore.bind(() => client, {});
    expect(item!.when!({ rowKind: "computer", id: "local", computerId: "local" })).toBe(false);
    computerIdentityStore.bind(() => client, { deviceKey: "device:mac-abcdef12" });
    expect(item!.when!({ rowKind: "computer", id: "local", computerId: "local" })).toBe(true);
    render(<><StudioSidebar computers={computers} rows={[]} selection="all" onSelect={vi.fn()} signedIn search="" onSearch={vi.fn()} split={0.35} onOpen={vi.fn()} onToggle={vi.fn()} /><ComputerIdentityEditor /></>);
    act(() => { item!.run!({ rowKind: "computer", id: computers[1]!.id, computerId: computers[1]!.id }); });
    const picker = await screen.findByRole("dialog", { name: "Icon and color" });
    fireEvent.click(within(picker).getByRole("radio", { name: "Emoji 🧊" }));
    await act(async () => { fireEvent.click(within(picker).getByRole("button", { name: "Done" })); });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Icon and color" })).toBeNull());
    expect(screen.getByRole("option", { name: new RegExp(computers[1]!.label) })).toHaveTextContent("🧊");
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ computerId: "device:mac-abcdef12", baseRevision: 0 }));
  });
});

// t22n review nits on 7d8573ea87: keyboard use of the picker's radio groups and tabs, and a conflict keeps the draft.
describe("Icon and color picker keyboard and conflicts", () => {
  it("gives each radio group one tab stop that arrow keys, Home and End move", () => {
    render(<ComputerIdentityPicker name="build-server" identity={{ color: "violet", emoji: "🐇" }} onDone={vi.fn()} onClose={vi.fn()} />);
    const colors = screen.getAllByRole("radio", { name: /color$/ });
    expect(colors.filter((radio) => radio.tabIndex === 0)).toEqual([screen.getByRole("radio", { name: "Violet color" })]);
    fireEvent.keyDown(screen.getByRole("radio", { name: "Violet color" }), { key: "ArrowRight" });
    const brown = screen.getByRole("radio", { name: "Brown color" });
    expect(brown).toHaveAttribute("aria-checked", "true");
    expect(brown).toHaveFocus();
    fireEvent.keyDown(brown, { key: "End" });
    expect(screen.getByRole("radio", { name: "Slate color" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("radio", { name: "Slate color" }), { key: "ArrowRight" });
    expect(screen.getByRole("radio", { name: "Violet color" })).toHaveAttribute("aria-checked", "true");
    const emoji = screen.getAllByRole("radio", { name: /^Emoji / });
    expect(emoji.filter((radio) => radio.tabIndex === 0)).toHaveLength(1);
    fireEvent.keyDown(screen.getByRole("radio", { name: "Emoji 🐇" }), { key: "ArrowLeft" });
    expect(screen.getByRole("radio", { name: "Emoji 🧊" })).toHaveFocus();
  });

  it("labels the grid as the panel of the selected tab", () => {
    render(<ComputerIdentityPicker name="build-server" identity={{ color: "violet", emoji: "🐇" }} onDone={vi.fn()} onClose={vi.fn()} />);
    const tab = screen.getByRole("tab", { name: "Emoji" });
    const panel = screen.getByRole("tabpanel", { name: "Emoji" });
    expect(tab.getAttribute("aria-controls")).toBe(panel.id);
    fireEvent.keyDown(tab, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Icon" })).toHaveFocus();
    expect(screen.getByRole("tabpanel", { name: "Icon" })).toBeInTheDocument();
  });

  it("keeps the owner's draft when a save meets a newer change", async () => {
    registerStudioBuiltins();
    const { client, set } = fakeClient();
    computerIdentityStore.bind(() => client, {});
    const computers = FIXTURE_COMPUTERS.slice(0, 1).concat(FIXTURE_COMPUTERS.filter((c) => c.id === "ssh:build-server"));
    render(<><StudioSidebar computers={computers} rows={[]} selection="all" onSelect={vi.fn()} signedIn search="" onSearch={vi.fn()} split={0.35} onOpen={vi.fn()} onToggle={vi.fn()} /><ComputerIdentityEditor /></>);
    act(() => { computerIdentityStore.open("ssh:build-server"); });
    const picker = await screen.findByRole("dialog", { name: "Icon and color" });
    fireEvent.click(within(picker).getByRole("radio", { name: "Emoji 🧊" }));
    set.mockRejectedValueOnce(Object.assign(new Error("conflict"), { code: "conflict" }));
    client.computers.identity.named!.list.mockResolvedValueOnce({ items: [{ computerId: "ssh:build-server", identity: { color: "pink", emoji: "🐙" }, name: null, revision: 4 }] });
    await act(async () => { fireEvent.click(within(picker).getByRole("button", { name: "Done" })); });
    const still = await screen.findByRole("dialog", { name: "Icon and color" });
    expect(within(still).getByRole("alert")).toHaveTextContent(/another device/);
    expect(within(still).getByRole("radio", { name: "Emoji 🧊" })).toHaveAttribute("aria-checked", "true");
  });
});

// Hamed: edit from Settings › Computers and the computer page too, with the same identity the sidebar shows.
describe("Settings rows and the computer page", () => {
  const node = { id: "84a35041-c77f-4272-887c-bda44724ae09", displayName: "old-thinkpad", transport: "ssh", online: true, lastSeenAt: null, issues: [], capacity: null } as never;

  it("the host-root editor names and resolves a computer the sidebar listed", async () => {
    const { client } = fakeClient();
    computerIdentityStore.bind(() => client, {});
    const computers = FIXTURE_COMPUTERS.filter((c) => c.id === "computer:main" || c.id === "ssh:build-server");
    render(<><StudioSidebar computers={computers} rows={[]} selection="all" onSelect={vi.fn()} signedIn search="" onSearch={vi.fn()} split={0.35} onOpen={vi.fn()} onToggle={vi.fn()} /><ComputerIdentityEditor /></>);
    act(() => { computerIdentityStore.open("ssh:build-server"); });
    const picker = await screen.findByRole("dialog", { name: "Icon and color" });
    expect(within(picker).getByLabelText("Computer name")).toHaveValue("build-server");
    const shown = assignComputerIdentities(computers.map((c) => c.id)).get("ssh:build-server")!;
    expect(within(picker).getByRole("radio", { name: `Emoji ${shown.emoji}` })).toHaveAttribute("aria-checked", "true");
  });

  it("a mark button opens the picker for its own computer, even one the sidebar doesn't list", async () => {
    const { client } = fakeClient();
    computerIdentityStore.bind(() => client, {});
    render(<><ComputerIdentityMarkButton computerId={`node:${"84a35041-c77f-4272-887c-bda44724ae09"}`} name="old-thinkpad" /><ComputerIdentityEditor /></>);
    fireEvent.click(screen.getByRole("button", { name: "Change icon and color for old-thinkpad" }));
    const picker = await screen.findByRole("dialog", { name: "Icon and color" });
    expect(within(picker).getByLabelText("Computer name")).toHaveValue("old-thinkpad");
  });

  it("Settings › Computers node rows and the computer page lead with the editable mark", () => {
    const { client } = fakeClient();
    computerIdentityStore.bind(() => client, {});
    render(<><ul><ComputeNodeRow node={node} now={Date.now()} /></ul><ComputerTab computer={FIXTURE_COMPUTERS.find((c) => c.id === "ssh:build-server")!} /></>);
    expect(screen.getByRole("button", { name: "Change icon and color for old-thinkpad" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change icon and color for build-server" })).toBeInTheDocument();
  });
});

// fid-settings asked: the Main computer row and owned rows of Settings › Computers (3g.8) lead with the editable mark
// too, keyed as the sidebar keys them (computer:primary, computer:<runtimeSlot>); their chevron still opens the detail.
describe("Settings › Computers Main and owned rows", () => {
  it("lead with the editable mark and keep the chevron to the detail", async () => {
    const { OwnedComputersPanel } = await import("../../packages/ui/src/owned-computers/OwnedComputersPanel.js");
    const { HostedComputerRow } = await import("../../packages/ui/src/owned-computers/HostedComputerRow.js");
    const { client } = fakeClient();
    computerIdentityStore.bind(() => client, {});
    const owned = { machineId: "0a1b2c3d-0000-4000-8000-000000000001", handle: "alice", runtimeSlot: "owned-0a1b2c3d", name: "Lab server", status: "online",
      lastSeenAt: null, os: null, arch: null, agentVersion: null, autoSecurityUpdates: true, backupsEnabled: false };
    const transport = { get: vi.fn(async () => ({ computers: [owned], limit: 3 })), patch: vi.fn(), remove: vi.fn() };
    const onOpenMain = vi.fn();
    render(<><OwnedComputersPanel scope="owner" transport={transport as never} leadingRow={<HostedComputerRow computerId="computer:primary" name="Main computer" detail="Matrix computer" connection="connected" onOpen={onOpenMain} />} /><ComputerIdentityEditor /></>);
    fireEvent.click(await screen.findByRole("button", { name: "Change icon and color for Lab server" }));
    const picker = await screen.findByRole("dialog", { name: "Icon and color" });
    expect(within(picker).getByLabelText("Computer name")).toHaveValue("Lab server");
    fireEvent.click(within(picker).getByRole("button", { name: "Close" }));
    expect(screen.getByRole("button", { name: "Change icon and color for Main computer" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open Main computer" }));
    expect(onOpenMain).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Open Lab server" })).toBeInTheDocument();
  });
});

// Hamed (2026-12-10): any computer renames, incl. this one; the name lives with the identity (synced) and on this
// device when there is no account. fid-settings and fid-shell read and write it through this API.
describe("computer names", () => {
  it("resolve as the owner's name, else the label, and save on their own", async () => {
    const { client, set } = fakeClient([{ computerId: "computer:primary", identity: null, name: "Build box", revision: 2 }]);
    computerIdentityStore.bind(() => client, {});
    await act(async () => { await computerIdentityStore.refresh(); });
    expect(computerIdentityStore.nameOf("computer:primary", "Main computer")).toBe("Build box");
    expect(computerIdentityStore.nameOf("ssh:build-server", "build-server")).toBe("build-server");
    expect(await setComputerName("ssh:build-server", "  Lab  ")).toEqual({ ok: true });
    expect(set).toHaveBeenLastCalledWith({ computerId: "ssh:build-server", name: "Lab", baseRevision: 0 });
    expect(computerIdentityStore.nameOf("ssh:build-server", "build-server")).toBe("Lab");
    expect(await setComputerName("computer:primary", null)).toEqual({ ok: true });
    expect(computerIdentityStore.nameOf("computer:primary", "Main computer")).toBe("Main computer");
    expect(validateComputerName("")).toEqual({ ok: false, error: expect.any(String) });
    expect(validateComputerName("x".repeat(65))).toEqual({ ok: false, error: expect.any(String) });
    expect(validateComputerName(" Kiki ")).toEqual({ ok: true, value: "Kiki" });
  });

  it("are kept on this device when there is no account", async () => {
    window.localStorage.clear();
    computerIdentityStore.bindLocal({ deviceKey: "device:mac-abcdef12" });
    expect(await setComputerName("local", "Hamed's MacBook")).toEqual({ ok: true });
    expect(await computerIdentityStore.save("local", { identity: { color: "lime", emoji: "🐸" } })).toEqual({ ok: true });
    computerIdentityStore.reset();
    computerIdentityStore.bindLocal({ deviceKey: "device:mac-abcdef12" });
    await act(async () => { await computerIdentityStore.refresh(); });
    expect(computerIdentityStore.nameOf("local", "This computer")).toBe("Hamed's MacBook");
    expect(computerIdentityStore.stored(["local"]).get("local")).toEqual({ color: "lime", emoji: "🐸" });
  });

  it("are edited in the picker, which keeps the name when Auto restores the icon", () => {
    const onDone = vi.fn();
    render(<ComputerIdentityPicker name="build-server" identity={{ color: "brown", emoji: "🐙" }} onDone={onDone} onClose={vi.fn()} />);
    const field = screen.getByRole("textbox", { name: "Computer name" });
    fireEvent.change(field, { target: { value: "Lab" } });
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenLastCalledWith({ color: "brown", emoji: "🐙" }, "Lab");
    fireEvent.click(screen.getByRole("button", { name: "Auto" }));
    expect(onDone).toHaveBeenLastCalledWith(null, "Lab");
    fireEvent.change(field, { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Done" })).toBeDisabled();
  });

  it("show on the sidebar's computer rows", async () => {
    const { client } = fakeClient([{ computerId: "ssh:build-server", identity: null, name: "Lab", revision: 1 }]);
    computerIdentityStore.bind(() => client, {});
    await act(async () => { await computerIdentityStore.refresh(); });
    const computers = FIXTURE_COMPUTERS.filter((c) => c.id === "computer:main" || c.id === "ssh:build-server");
    render(<StudioSidebar computers={computers} rows={[]} selection="all" onSelect={vi.fn()} signedIn search="" onSearch={vi.fn()} split={0.35} onOpen={vi.fn()} onToggle={vi.fn()} />);
    expect(screen.getByRole("option", { name: /^Lab/ })).toBeInTheDocument();
  });
});

// WS-15 P1 follow-up: a new Studio against a platform from before computer names keeps showing icons and revisions,
// saves icons through the released operation, and says renaming isn't available rather than failing silently.
describe("against a platform from before computer names", () => {
  it("falls back to the released operations: icons show and save, names report unsupported", async () => {
    const { client, legacySet } = fakeClient([{ computerId: "computer:primary", identity: { color: "cyan", emoji: "🦊" }, revision: 3 }], { named: false });
    computerIdentityStore.bind(() => client, {});
    await act(async () => { await computerIdentityStore.refresh(); });
    expect(computerIdentityStore.stored(["computer:primary"]).get("computer:primary")).toEqual({ color: "cyan", emoji: "🦊" });
    expect(computerIdentityStore.getSnapshot().namesSupported).toBe(false);
    expect(await setComputerName("computer:primary", "Build box")).toEqual({ ok: false, reason: "unsupported" });
    expect(await computerIdentityStore.save("computer:primary", { identity: { color: "pink", emoji: "🐙" } })).toEqual({ ok: true });
    expect(legacySet).toHaveBeenLastCalledWith({ computerId: "computer:primary", identity: { color: "pink", emoji: "🐙" }, baseRevision: 3 });
    expect(computerIdentityStore.stored(["computer:primary"]).get("computer:primary")).toEqual({ color: "pink", emoji: "🐙" });
  });

  it("falls back when the named list fails (an older platform answering not found), keeping the icons", async () => {
    const { client } = fakeClient([{ computerId: "computer:primary", identity: { color: "cyan", emoji: "🦊" }, revision: 3 }]);
    client.computers.identity.named!.list.mockRejectedValueOnce(Object.assign(new Error("not_found"), { code: "not_found" }));
    computerIdentityStore.bind(() => client, {});
    await act(async () => { await computerIdentityStore.refresh(); });
    expect(computerIdentityStore.stored(["computer:primary"]).get("computer:primary")).toEqual({ color: "cyan", emoji: "🦊" });
  });
});

// WS-15 review of 63e9e5d38b: a save that completes after the store moved to another account must not land in the
// new account's view, and only an explicit missing-operation answer turns names off.
describe("store fences and capability", () => {
  it("drops a save that completes after the store was rebound to another account", async () => {
    const alice = fakeClient([{ computerId: "computer:primary", identity: null, name: null, revision: 4 }]);
    let release!: () => void;
    alice.client.computers.identity.named!.set = vi.fn(() => new Promise((resolve) => { release = () => resolve({ computerId: "computer:primary", identity: null, name: "Alice's box", revision: 5 }); })) as never;
    computerIdentityStore.bind(() => alice.client, {});
    await act(async () => { await computerIdentityStore.refresh(); });
    const pending = setComputerName("computer:primary", "Alice's box");
    const bob = fakeClient([{ computerId: "computer:primary", identity: null, name: "Bob's box", revision: 8 }]);
    computerIdentityStore.bind(() => bob.client, {});
    await act(async () => { await computerIdentityStore.refresh(); });
    act(() => { computerIdentityStore.open("computer:primary"); });
    release();
    expect(await pending).toEqual({ ok: false, reason: "stale" });
    expect(computerIdentityStore.nameOf("computer:primary", "Main computer")).toBe("Bob's box");
    expect(computerIdentityStore.getSnapshot().entries.get("computer:primary")?.revision).toBe(8);
    expect(computerIdentityStore.getSnapshot().editing).toEqual({ computerId: "computer:primary" });
  });

  it("reports stale, not conflict, when another account binds during the conflict reload", async () => {
    const alice = fakeClient([{ computerId: "computer:primary", identity: null, name: null, revision: 4 }]);
    computerIdentityStore.bind(() => alice.client, {});
    await act(async () => { await computerIdentityStore.refresh(); });
    alice.client.computers.identity.named!.set = vi.fn(async () => { throw Object.assign(new Error("conflict"), { code: "conflict" }); }) as never;
    let releaseList!: () => void;
    alice.client.computers.identity.named!.list.mockImplementationOnce(() => new Promise((resolve) => { releaseList = () => resolve({ items: [] }); }));
    const pending = setComputerName("computer:primary", "Alice's box");
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    const bob = fakeClient([{ computerId: "computer:primary", identity: null, name: "Bob's box", revision: 8 }]);
    computerIdentityStore.bind(() => bob.client, {});
    await act(async () => { await computerIdentityStore.refresh(); });
    releaseList();
    expect(await pending).toEqual({ ok: false, reason: "stale" });
    expect(computerIdentityStore.nameOf("computer:primary", "Main computer")).toBe("Bob's box");
  });

  it("keeps names and rename when the named list times out, and turns them off only for a missing operation", async () => {
    const { client } = fakeClient([{ computerId: "computer:primary", identity: null, name: "Build box", revision: 2 }]);
    computerIdentityStore.bind(() => client, {});
    await act(async () => { await computerIdentityStore.refresh(); });
    client.computers.identity.named!.list.mockRejectedValueOnce(Object.assign(new Error("timeout"), { code: "timeout" }));
    await act(async () => { await computerIdentityStore.refresh(); });
    expect(computerIdentityStore.nameOf("computer:primary", "Main computer")).toBe("Build box");
    expect(computerIdentityStore.getSnapshot().namesSupported).toBe(true);
    client.computers.identity.named!.list.mockRejectedValueOnce(Object.assign(new Error("update_required"), { code: "update_required" }));
    await act(async () => { await computerIdentityStore.refresh(); });
    expect(computerIdentityStore.getSnapshot().namesSupported).toBe(false);
  });
});

// Hamed 16:2x: a generic or duplicate device label shows a friendly name from the owner's theme (stable per
// machine); meaningful labels and the owner's own names stay; the owner picks the theme.
describe("smart default names", () => {
  const node = "node:84a35041-c77f-4272-887c-bda44724ae09";

  it("give generic and duplicate labels a theme word and keep meaningful ones", async () => {
    const { client } = fakeClient();
    computerIdentityStore.bind(() => client, {});
    await act(async () => { await computerIdentityStore.refresh(); });
    computerIdentityStore.setKnown([
      { id: "computer:primary", name: "Main computer" }, { id: "local", name: "This computer" },
      { id: node, name: "Ubuntu-noble-latest-amd64-base.zst" }, { id: "ssh:a", name: "kiki" }, { id: "ssh:b", name: "kiki" },
    ]);
    expect(computerIdentityStore.nameOf("computer:primary", "Main computer")).toBe("Main computer");
    expect(computerIdentityStore.nameOf("local", "This computer")).toBe("This computer");
    const nodeName = computerIdentityStore.nameOf(node, "Ubuntu-noble-latest-amd64-base.zst");
    expect(COMPUTER_NAME_THEMES.plants.words).toContain(nodeName);
    expect(computerIdentityStore.nameOf(node, "Ubuntu-noble-latest-amd64-base.zst")).toBe(nodeName);
    const names = ["ssh:a", "ssh:b"].map((id) => computerIdentityStore.nameOf(id, "kiki"));
    expect(names).toContain("kiki");
    expect(new Set(names).size).toBe(2);
  });

  it("give each computer its default ignoring its own name, equal to nameOf while it isn't renamed (fid-shell)", async () => {
    const { client } = fakeClient([{ computerId: "ssh:b", identity: null, name: "Bench", revision: 1 }]);
    computerIdentityStore.bind(() => client, {});
    await act(async () => { await computerIdentityStore.refresh(); });
    computerIdentityStore.setKnown([{ id: "ssh:a", name: "kiki" }, { id: "ssh:b", name: "kiki" }, { id: "ssh:c", name: "localhost" }]);
    for (const id of ["ssh:a", "ssh:c"]) expect(computerIdentityStore.defaultNameOf(id, "x")).toBe(computerIdentityStore.nameOf(id, "x"));
    expect(computerIdentityStore.nameOf("ssh:b", "kiki")).toBe("Bench");
    const bDefault = computerIdentityStore.defaultNameOf("ssh:b", "kiki");
    expect(bDefault).not.toBe("Bench");
    expect(bDefault).not.toBe(computerIdentityStore.nameOf("ssh:a", "kiki"));
    expect(bDefault).not.toBe(computerIdentityStore.nameOf("ssh:c", "localhost"));
  });

  it("keep a device someone named over a generic computer that sorts first, and rename nobody when one joins (t22n)", async () => {
    const { client } = fakeClient();
    computerIdentityStore.bind(() => client, {});
    await act(async () => { await computerIdentityStore.refresh(); });
    const wantsFern = Array.from({ length: 400 }, (_, i) => `node:${i}`)
      .find((id) => defaultComputerName({ deviceName: "localhost", machineId: id, theme: "plants", taken: [] }) === "Fern")!;
    computerIdentityStore.setKnown([{ id: wantsFern, name: "localhost" }, { id: "ssh:zz", name: "Fern" }, { id: "ssh:kiki", name: "kiki" }]);
    expect(computerIdentityStore.nameOf("ssh:zz", "Fern")).toBe("Fern");
    const before = [wantsFern, "ssh:zz", "ssh:kiki"].map((id) => computerIdentityStore.nameOf(id, "x"));
    computerIdentityStore.setKnown([{ id: "computer:aaa", name: "studio-mac" }, { id: wantsFern, name: "localhost" }, { id: "ssh:zz", name: "Fern" }, { id: "ssh:kiki", name: "kiki" }]);
    expect([wantsFern, "ssh:zz", "ssh:kiki"].map((id) => computerIdentityStore.nameOf(id, "x"))).toEqual(before);
  });

  it("follow the owner's theme, which saves against the revision read", async () => {
    const { client } = fakeClient();
    computerIdentityStore.bind(() => client, {});
    await act(async () => { await computerIdentityStore.refresh(); });
    computerIdentityStore.setKnown([{ id: node, name: "localhost" }]);
    expect(COMPUTER_NAME_THEMES.plants.words).toContain(computerIdentityStore.nameOf(node, "localhost"));
    expect(await setComputerNameTheme("sky")).toEqual({ ok: true });
    expect(computerIdentityStore.getSnapshot().theme).toEqual({ theme: "sky", revision: 1 });
    expect(COMPUTER_NAME_THEMES.sky.words).toContain(computerIdentityStore.nameOf(node, "localhost"));
    expect(client.computers.identity.theme!.set).toHaveBeenLastCalledWith({ theme: "sky", baseRevision: 0 });
  });
});
