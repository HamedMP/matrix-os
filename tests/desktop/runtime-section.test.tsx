// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RuntimeSection from "../../desktop/src/renderer/src/features/settings/sections/RuntimeSection";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";
import { useRuntimeComputers } from "../../desktop/src/renderer/src/stores/runtime-computers";

const computers = {
  items: [
    {
      handle: "operator",
      runtimeSlot: "primary",
      label: "Main Computer",
      availability: "available",
      kind: "customer",
      gatewayPath: "/vm/operator",
      capabilities: [],
    },
    {
      handle: "operator-review",
      runtimeSlot: "review",
      label: "Additional Computer",
      availability: "available",
      kind: "preview",
      gatewayPath: "/vm/operator-review?runtime=review",
      capabilities: [],
    },
    {
      handle: "operator-preview",
      runtimeSlot: "preview",
      label: "Preview Computer",
      availability: "starting",
      kind: "preview",
      gatewayPath: "/vm/operator-preview?runtime=preview",
      capabilities: [],
    },
  ],
  selectedSlot: "primary",
  hasMore: false,
  limit: 20,
};

describe("desktop runtime settings", () => {
  beforeEach(() => {
    useConnection.setState(useConnection.getInitialState(), true);
    useRuntimeComputers.setState(useRuntimeComputers.getInitialState(), true);
    useConnection.setState({
      status: "signed-in",
      handle: "operator",
      platformHost: "https://app.matrix-os.com",
      runtimeSlot: "primary",
    });
    window.operator = {
      invoke: vi.fn(async (channel: string) => {
        if (channel === "runtime:list-computers") return computers;
        return { ok: true };
      }),
      on: vi.fn(() => () => undefined),
    };
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows the owner's bounded computers instead of a free-text runtime field", async () => {
    render(<RuntimeSection />);

    await waitFor(() => expect(screen.getByText("Main Computer")).not.toBeNull());
    expect(window.operator.invoke).toHaveBeenCalledWith("runtime:list-computers", {});
    expect(screen.getByText("operator-review")).not.toBeNull();
    expect(screen.getByText("operator-preview · Starting")).not.toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Current computer" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Preview Computer is starting" }).hasAttribute("disabled")).toBe(true);
  });

  it("switches only to an available owner computer", async () => {
    const selectRuntime = vi.fn(async () => undefined);
    useConnection.setState({ selectRuntime });

    render(<RuntimeSection />);
    await waitFor(() => expect(screen.getByText("Additional Computer")).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Use Additional Computer" }));

    await waitFor(() => expect(selectRuntime).toHaveBeenCalledWith("review"));
  });

  it("drives the current badge from the server-reported selected slot when the profile is stale", async () => {
    window.operator.invoke = vi.fn(async (channel: string) => {
      if (channel === "runtime:list-computers") return { ...computers, selectedSlot: "review" };
      return { ok: true };
    });
    const selectRuntime = vi.fn(async () => undefined);
    useConnection.setState({ selectRuntime });

    render(<RuntimeSection />);
    await waitFor(() => expect(screen.getByText("Additional Computer")).not.toBeNull());

    expect(screen.getByRole("button", { name: "Current computer" }).hasAttribute("disabled")).toBe(true);
    const staleProfileButton = screen.getByRole("button", { name: "Use Main Computer" });
    expect(staleProfileButton.hasAttribute("disabled")).toBe(false);
    fireEvent.click(staleProfileButton);
    await waitFor(() => expect(selectRuntime).toHaveBeenCalledWith("primary"));
  });

  it("contains malformed responses and switching failures behind safe messages", async () => {
    window.operator.invoke = vi.fn(async (channel: string) => {
      if (channel === "runtime:list-computers") {
        return { items: [{ runtimeSlot: "../secret", token: "raw-secret" }] };
      }
      return { ok: true };
    });
    const selectRuntime = vi.fn(async () => {
      throw new Error("/home/matrix/private token=raw-secret");
    });
    useConnection.setState({ selectRuntime });

    render(<RuntimeSection />);
    await waitFor(() => expect(screen.getByText("Computers are unavailable right now.")).not.toBeNull());
    expect(screen.queryByText(/raw-secret|\/home\/matrix/i)).toBeNull();

    act(() => {
      window.operator.invoke = vi.fn(async (channel: string) => {
        if (channel === "runtime:list-computers") return computers;
        return { ok: true };
      });
      useRuntimeComputers.setState({ status: "idle" });
    });
    fireEvent.click(screen.getByRole("button", { name: "Refresh computers" }));
    await waitFor(() => expect(screen.getByText("Additional Computer")).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Use Additional Computer" }));
    await waitFor(() => expect(screen.getByText("Couldn't switch computers. Try again.")).not.toBeNull());
    expect(screen.queryByText(/raw-secret|\/home\/matrix/i)).toBeNull();
  });

  // Figma 3g.8 "Matrix computer · eu-central" on Electron (WS-15 775607f728): the primary card shows its verified
  // hosted region; other computers never do. Fault: a region on the wrong card, or one invented when absent.
  it("shows the primary computer's verified region on its card only", async () => {
    window.operator.invoke = vi.fn(async (channel: string) => channel === "runtime:list-computers"
      ? { ...computers, items: computers.items.map((item) => item.runtimeSlot === "primary" ? { ...item, hostedRegion: "eu-central" } : item) }
      : { ok: true });
    render(<RuntimeSection />);
    expect(await screen.findByText("operator · eu-central")).toBeTruthy();
    expect(screen.getAllByText(/eu-central|us-east|us-west/)).toHaveLength(1);
  });

  // Lead (QA c12cf3d727, 01a-computers-laptop-light): Electron Computers showed two 'Your computers' cards, the
  // switcher and the owned list, with the owned laptop in both. Figma 3g.8 has one list: every computer once, with
  // Use / Current, rename, its connection state and Add computer. Fault: duplicate cards or a computer listed twice.
  it("lists every computer once in one 'Your computers' card with Use / Current and rename", async () => {
    const laptop = { machineId: "6f1c2b9a-0d4e-4c55-9a0b-1d2e3f405162", handle: "operator", runtimeSlot: "owned-1a2b3c4d", name: "QA Laptop",
      status: "online", lastSeenAt: new Date().toISOString(), os: "linux", arch: "x86_64", agentVersion: "1.0.0", autoSecurityUpdates: true, backupsEnabled: false };
    window.operator.invoke = vi.fn(async (channel: string) => channel === "runtime:list-computers"
      ? { ...computers, items: [computers.items[0], { handle: "operator", runtimeSlot: laptop.runtimeSlot, label: "QA Laptop", availability: "available",
        kind: "owned", gatewayPath: `/vm/operator?runtime=${laptop.runtimeSlot}`, capabilities: [] }] }
      : { ok: true });
    const account = { get: vi.fn(async () => ({ computers: [laptop], limit: 3 })), put: vi.fn(), patch: vi.fn(), delete: vi.fn() };
    const selectRuntime = vi.fn(async () => undefined);
    useConnection.setState({ selectRuntime, api: { forRuntime: vi.fn(() => account),
      forSession: vi.fn(() => ({ get: vi.fn(async () => ({ revision: 1, defaultComputer: "primary", keepAgentsRunning: true })), put: vi.fn() })) } as never });
    render(<RuntimeSection />);
    expect(await screen.findByRole("button", { name: "Use QA Laptop" })).toBeTruthy();
    expect(screen.getAllByText("Your computers")).toHaveLength(1);
    expect(screen.getAllByText("QA Laptop")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Current computer" }).hasAttribute("disabled")).toBe(true);
    // 3g.8: an owned computer is renamed in its view (chevron); the Main computer in place.
    expect(screen.getByRole("button", { name: "Open QA Laptop" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rename Main Computer" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Add computer/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use QA Laptop" }));
    await waitFor(() => expect(selectRuntime).toHaveBeenCalledWith(laptop.runtimeSlot));
  });

  // Figma 3g.8 Defaults on Electron (WS-15 616f386946): read from the owner's Main gateway (primary session), even
  // while this window shows another runtime. Fault: defaults read from or written to the selected runtime.
  it("reads the Defaults card from the owner's Main session", async () => {
    const main = { get: vi.fn(async () => ({ revision: 1, defaultComputer: "primary", keepAgentsRunning: true })), put: vi.fn() };
    const forSession = vi.fn(() => main);
    useConnection.setState({ runtimeSlot: "review", authGeneration: 4,
      api: { forSession, forRuntime: vi.fn(() => ({ get: vi.fn(async () => ({ computers: [], limit: 3 })) })),
        get: vi.fn(async () => { throw new Error("not this one"); }) } as never });
    render(<RuntimeSection />);
    expect(await screen.findByRole("switch", { name: "Keep agents running when Matrix closes" })).toBeTruthy();
    expect(forSession).toHaveBeenCalledWith({ runtimeSlot: "primary", authGeneration: 4 });
    expect(main.get).toHaveBeenCalledWith("/api/studio/computer-defaults", expect.anything());
  });
});
