// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComputeNodesClient, SetupImportClient } from "@matrix-os/client";
import type { InstallCommand, Readiness } from "@matrix-os/contracts/compute-nodes";
import type { ScanResult } from "@matrix-os/contracts/setup-import";
import { AddComputerView, ComputeNodesList, FixIssuesView, PairingPanel, createComputeNodesFixtureClient } from "../../../packages/ui/src/compute-onboarding/index.js";
import { BringYourSetupView, createSetupImportFixtureClient } from "../../../packages/ui/src/setup-import/index.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const minutes = (n: number) => new Date(Date.now() + n * 60_000);

describe("UI review fixes on section 87", () => {
  // Fault: replay records the live pair code, install command, IPs and fingerprints.
  it("keeps every section 87 page out of session replay", async () => {
    const compute = createComputeNodesFixtureClient({ claimAfterLookups: 0 });
    const pending = await compute.enrollments.lookup({ userCode: "K7M4-P9Q2" });
    const views = [
      <AddComputerView client={createComputeNodesFixtureClient()} onPending={vi.fn()} />,
      <PairingPanel client={compute} pending={pending} onDone={vi.fn()} onBack={vi.fn()} />,
      <ComputeNodesList client={compute} />,
      <FixIssuesView client={compute} />,
      <BringYourSetupView client={createSetupImportFixtureClient()} />,
    ];
    for (const view of views) {
      const { container } = render(view);
      expect(container.querySelector(".cx-page")!.classList.contains("ph-no-capture")).toBe(true);
      cleanup();
    }
  });

  // Fault: after choosing Full host, Copy still hands out the command without --full.
  it("never offers the previous command while a new one loads, and shows a failed refresh", async () => {
    const base = createComputeNodesFixtureClient();
    let release: (() => void) | null = null;
    let fail = false;
    const client: ComputeNodesClient = {
      ...base,
      installCommand: (input, options) => (input.footprint === "full"
        ? new Promise<InstallCommand>((resolve, reject) => { release = () => (fail ? reject(new Error("unavailable")) : base.installCommand(input, options).then(resolve)); })
        : base.installCommand(input, options)),
    };
    render(<AddComputerView client={client} onPending={vi.fn()} />);
    const card = await screen.findByTestId("install-command");
    await within(card).findByText(/--pair K7M4-P9Q2$/);
    fireEvent.click(screen.getByRole("radio", { name: /Full host/ }));
    expect(within(card).queryByText(/--pair K7M4-P9Q2$/)).toBeNull();
    expect((within(card).getByRole("button", { name: "Copy" }) as HTMLButtonElement).disabled).toBe(true);
    fail = true;
    await act(async () => { release!(); });
    expect(await within(card).findByText("Command unavailable")).toBeTruthy();
    expect((within(card).getByRole("button", { name: "Copy" }) as HTMLButtonElement).disabled).toBe(true);
  });

  // Fault: a dead code stays on screen and the page polls forever, eating Approve's rate limit.
  it("shows the code's expiry, stops checking at expiry and offers a new code", async () => {
    const lookup = vi.fn(async () => { throw new Error("not_found"); });
    const base = createComputeNodesFixtureClient();
    const client: ComputeNodesClient = {
      ...base, enrollments: { ...base.enrollments, lookup },
      installCommand: async (input) => ({ ...(await base.installCommand(input)), expiresAt: new Date(Date.now() - 1000).toISOString() }),
    };
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<AddComputerView client={client} onPending={vi.fn()} />);
    expect(await screen.findByText("Code expired")).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(lookup).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "New code" })).toBeTruthy();
  });

  it("stops checking on an error other than not found", async () => {
    const lookup = vi.fn(async () => { throw Object.assign(new Error("busy"), { code: "busy" }); });
    const base = createComputeNodesFixtureClient();
    const client: ComputeNodesClient = {
      ...base, enrollments: { ...base.enrollments, lookup },
      installCommand: async (input) => ({ ...(await base.installCommand(input)), expiresAt: minutes(15).toISOString() }),
    };
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<AddComputerView client={client} onPending={vi.fn()} />);
    expect(await screen.findByText(/Expires in 1[45]:\d\d/)).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(3_100); });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Couldn't check for the machine.")).toBeTruthy();
  });

  // Fault: an expired or already-decided pairing leaves the user with no way out.
  it("always offers a way back from pairing, and a new code once it expired", async () => {
    const compute = createComputeNodesFixtureClient({ claimAfterLookups: 0 });
    const pending = { ...(await compute.enrollments.lookup({ userCode: "K7M4-P9Q2" })), expiresAt: new Date(Date.now() - 1000).toISOString() };
    const onBack = vi.fn();
    render(<PairingPanel client={compute} pending={pending} onDone={vi.fn()} onBack={onBack} />);
    expect(screen.getByText(/This code expired/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Get a new code" }));
    expect(onBack).toHaveBeenCalledTimes(1);
    cleanup();
    render(<PairingPanel client={compute} pending={{ ...pending, expiresAt: minutes(10).toISOString() }} onDone={vi.fn()} onBack={onBack} />);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onBack).toHaveBeenCalledTimes(2);
  });

  // Fault: readiness freezes after 60 s while the copy says it keeps trying.
  it("keeps checking slowly after a minute and offers fixes and Computers", async () => {
    const compute = createComputeNodesFixtureClient({ claimAfterLookups: 0 });
    const pending = { ...(await compute.enrollments.lookup({ userCode: "K7M4-P9Q2" })), expiresAt: minutes(10).toISOString() };
    const stuck: Readiness = { nodeId: "node-new", checks: (["transport", "identity", "engine", "capacity", "power"] as const).map((id) => ({ id, label: id, state: "running" as const, detail: null })) };
    const readiness = vi.fn(async () => stuck);
    const onDone = vi.fn();
    const onFixes = vi.fn();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<PairingPanel client={{ ...compute, readiness }} pending={pending} onDone={onDone} onFixes={onFixes} onBack={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(readiness).toHaveBeenCalled());
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
    expect(screen.getByText(/Still checking every 10 s/)).toBeTruthy();
    const calls = readiness.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    expect(readiness.mock.calls.length).toBeGreaterThan(calls);
    fireEvent.click(screen.getByRole("button", { name: "See fixes" }));
    expect(onFixes).toHaveBeenCalledWith("node-new");
    fireEvent.click(screen.getByRole("button", { name: "Go to Computers" }));
    expect(onDone).toHaveBeenCalledWith("node-new");
  });

  async function toImport(client: SetupImportClient) {
    render(<BringYourSetupView client={client} computerId="local" />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview" }));
    fireEvent.click(await screen.findByRole("button", { name: "Import" }));
    await screen.findByTestId("import-progress");
  }

  // Fault: a cancelled import is titled "Setup imported" with a report button.
  it("titles a stopped import by what happened", async () => {
    await toImport(createSetupImportFixtureClient());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("Import cancelled")).toBeTruthy();
    expect(screen.queryByText("Setup imported")).toBeNull();
  });

  // Fault: a partial undo says "Nothing changed" and leaves undone items shown as Done.
  it("reports a partial undo and shows what was undone", async () => {
    const client = createSetupImportFixtureClient();
    const real = client.runs.undoItem;
    let calls = 0;
    client.runs.undoItem = async (input, options) => {
      calls += 1;
      if (calls === 2) throw new Error("unavailable");
      return real(input, options);
    };
    await toImport(client);
    fireEvent.click(within(screen.getByTestId("import-row-live")).getByRole("button", { name: "Detach" }));
    expect(await screen.findByText("Undid 1 of 2. Try the rest again.")).toBeTruthy();
    expect(screen.queryByText(/Nothing changed/)).toBeNull();
    expect(within(screen.getByTestId("import-row-live")).getByText("2 attached · 0 restarted")).toBeTruthy();
  });

  // Fault: on Electron "local" means this computer, but the scan runs on the Matrix computer.
  it("names the active computer while scanning and clears the progress copy when results arrive", async () => {
    render(<BringYourSetupView client={createSetupImportFixtureClient({ latencyMs: 40 })} />);
    expect(await screen.findByText("Scanning This computer, where your Matrix runs.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "This computer · 6 tools found" }).getAttribute("aria-pressed")).toBe("true");
    expect(await screen.findAllByTestId("detected-tool")).toHaveLength(12);
    expect(screen.queryByText("Scanning This computer, where your Matrix runs.")).toBeNull();
  });

  it("keeps the Matrix computer location explicit when the server offers one target", async () => {
    const client = createSetupImportFixtureClient();
    client.targets = async () => [{ computerId: "local", computerName: "Main computer", toolsFound: 6 }];
    render(<BringYourSetupView client={client} />);
    expect(await screen.findAllByTestId("detected-tool")).toHaveLength(12);
    expect(screen.getByText("Tools were scanned on Main computer, where your Matrix runs.")).toBeTruthy();
  });

  it("withdraws the previous computer's tool choices while the selected computer scans", async () => {
    const client = createSetupImportFixtureClient();
    const scan = client.scan;
    const second = Promise.withResolvers<ScanResult>();
    client.scan = (input, options) => input.computerId === "node-thinkpad" ? second.promise : scan(input, options);
    render(<BringYourSetupView client={client} />);

    await screen.findByRole("checkbox", { name: "Import Claude Code" });
    fireEvent.click(screen.getByRole("button", { name: "old-thinkpad · 3 tools" }));

    expect(screen.queryByRole("checkbox", { name: "Import Claude Code" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Preview", exact: true })).toBeNull();
    await act(async () => {
      const result = await scan({ computerId: "node-thinkpad" });
      second.resolve({ ...result, tools: result.tools.filter((tool) => tool.source === "codex") });
    });
    expect(await screen.findAllByTestId("detected-tool")).toHaveLength(1);
    expect(screen.getByRole("checkbox", { name: "Import Codex CLI" })).toBeTruthy();
  });

  it("offers Retry after the selected computer fails, then previews only that computer's tools", async () => {
    const client = createSetupImportFixtureClient();
    const scan = client.scan;
    let attempts = 0;
    client.scan = async (input, options) => {
      if (input.computerId !== "node-thinkpad") return scan(input, options);
      attempts += 1;
      if (attempts === 1) throw new Error("unavailable");
      const result = await scan(input, options);
      return { ...result, tools: result.tools.filter((tool) => tool.source === "herdr") };
    };
    const create = vi.spyOn(client.runs, "create");
    render(<BringYourSetupView client={client} />);

    await screen.findByRole("checkbox", { name: "Import Claude Code" });
    fireEvent.click(screen.getByRole("button", { name: "old-thinkpad · 3 tools" }));
    expect(await screen.findByText("Scan unavailable")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Preview", exact: true })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Retry", exact: true }));
    expect(await screen.findAllByTestId("detected-tool")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Preview", exact: true }));
    expect(create).toHaveBeenCalledWith({ computerId: "node-thinkpad", sources: ["herdr"] });
    expect(await screen.findByRole("heading", { name: "Review import" })).toBeTruthy();
  });
});
