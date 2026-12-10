// @vitest-environment jsdom
import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AddComputerView, ComputeNodesList, ComputeOnboardingFlow, FixIssuesView, PairingPanel, createComputeNodesFixtureClient, registerComputeOnboardingStudio,
} from "../../../packages/ui/src/compute-onboarding/index.js";
import {
  AdoptedPaneHeader, BringYourSetupView, ImportDoneBanner, createSetupImportFixtureClient, registerSetupImportStudio,
} from "../../../packages/ui/src/setup-import/index.js";
import { createActions, studioCommands, tabSurfaces, visibleEntries } from "../../../packages/ui/src/studio/registry/registries.js";
import { settingsPages } from "../../../packages/ui/src/settings/registry.js";

const now = () => new Date("2026-12-09T10:00:00.000Z");
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// The expiry countdown reads the wall clock, so the pending enrollment does too.
async function pendingFor(client = createComputeNodesFixtureClient({ claimAfterLookups: 0 })) {
  return { client, pending: await client.enrollments.lookup({ userCode: "K7M4-P9Q2" }) };
}

describe("87.1 / 87.10 Add a computer", () => {
  it("lets the owner choose an install mode and inspect its information with separate keyboard stops", async () => {
    render(<AddComputerView client={createComputeNodesFixtureClient()} onPending={vi.fn()} />);
    const mode = screen.getByRole("radiogroup", { name: "Install mode" });
    const full = within(mode).getByRole("radio", { name: /Full host/ });
    const info = within(mode).getByRole("button", { name: /Runs the whole Matrix OS/ });
    expect(full.contains(info)).toBe(false);
    act(() => full.focus());
    expect(document.activeElement).toBe(full);
    expect(full.tabIndex).toBe(0);
    fireEvent.click(full);
    expect(full.getAttribute("aria-checked")).toBe("true");
    act(() => info.focus());
    expect(document.activeElement).toBe(info);
    expect(info.tabIndex).toBe(0);
    await waitFor(() => {
      const tooltip = within(mode).getAllByRole("tooltip").find((tip) => tip.textContent?.startsWith("Runs the whole Matrix OS"));
      expect(tooltip?.style.opacity).toBe("1");
    });
  });

  it("rebuilds the one-line command from OS, footprint, sidecar and connection", async () => {
    render(<AddComputerView client={createComputeNodesFixtureClient()} onPending={vi.fn()} />);
    const command = await screen.findByTestId("install-command");
    expect(await within(command).findByText(/--join --pair K7M4-P9Q2$/)).toBeTruthy();
    expect(within(command).getByText("# Options: --dry-run · --user · --tarball-file")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Browser sidecar" }));
    expect(await within(command).findByText(/--browser$/)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /Full host/ }));
    expect(await within(command).findByText(/--full --browser$/)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /Raspberry Pi/ }));
    expect(screen.getByRole("radio", { name: /Raspberry Pi/ }).getAttribute("aria-checked")).toBe("true");
    // Connection defaults to Tailscale; Keep awake starts on.
    expect(screen.getByRole("radio", { name: /Tailscale/ }).getAttribute("aria-checked")).toBe("true");
    expect((screen.getByRole("checkbox", { name: "Keep awake" }) as HTMLInputElement).checked).toBe(true);
  });

  it("offers Push via SSH with the same single-use code and lists the pre-flight checks", async () => {
    render(<AddComputerView client={createComputeNodesFixtureClient()} onPending={vi.fn()} />);
    const command = await screen.findByTestId("install-command");
    await within(command).findByText(/--pair K7M4-P9Q2$/);
    fireEvent.click(within(command).getByRole("button", { name: "Push via SSH" }));
    expect(within(command).getByText("$ matrix join ssh://user@host --pair K7M4-P9Q2")).toBeTruthy();
    const preflight = screen.getByRole("region", { name: "Pre-flight checks" });
    expect(within(preflight).getAllByRole("listitem")).toHaveLength(5);
    fireEvent.click(within(preflight).getByRole("button", { name: /Details/ }));
    expect(within(preflight).getByText(/changes nothing/)).toBeTruthy();
  });

  // Fault: the wizard never notices the machine that ran its command, so the owner is stuck on 87.1.
  it("moves to approval once a machine claims the wizard's code", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const onPending = vi.fn();
    const client = createComputeNodesFixtureClient({ claimAfterLookups: 1 });
    const lookup = vi.spyOn(client.enrollments, "lookup");
    render(<AddComputerView client={client} onPending={onPending} />);
    await screen.findByText(/--pair K7M4-P9Q2$/);
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect(onPending).not.toHaveBeenCalled();
    expect(lookup).toHaveBeenCalledWith({ userCode: "K7M4-P9Q2", includeNetworkOffer: true }, { signal: expect.any(AbortSignal) });
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    await waitFor(() => expect(onPending).toHaveBeenCalledWith(expect.objectContaining({ userCode: "K7M4-P9Q2", hostname: "old-thinkpad" })));
  });

  // Fault: a lookalike code (O/0) is sent for approval, approving the wrong machine.
  it("accepts a typed code only in the unambiguous alphabet", async () => {
    const onPending = vi.fn();
    const client = createComputeNodesFixtureClient();
    const lookup = vi.spyOn(client.enrollments, "lookup");
    render(<AddComputerView client={client} onPending={onPending} />);
    fireEvent.click(await screen.findByRole("button", { name: "Show QR" }));
    const entry = screen.getByTestId("enter-code");
    fireEvent.change(within(entry).getByRole("textbox", { name: "Pairing code" }), { target: { value: "K7M0-P9Q2" } });
    expect((within(entry).getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(entry).getByRole("textbox", { name: "Pairing code" }), { target: { value: "abcd-efgh" } });
    fireEvent.click(within(entry).getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(onPending).toHaveBeenCalledWith(expect.objectContaining({ userCode: "ABCD-EFGH" })));
    expect(lookup).toHaveBeenCalledWith({ userCode: "ABCD-EFGH", includeNetworkOffer: true });
  });
});

describe("87.2 Pairing", () => {
  it("shows the code, the host identity to compare, and waits before approval", async () => {
    const { client, pending } = await pendingFor();
    render(<PairingPanel client={client} pending={pending} onDone={vi.fn()} onBack={vi.fn()} />);
    expect(screen.getByText("Pairing old-thinkpad…")).toBeTruthy();
    expect(screen.getByText("Handshake verified")).toBeTruthy();
    expect(screen.getByText("K7M4-P9Q2")).toBeTruthy();
    expect(screen.getByText(/^Expires in 13:4\d$/)).toBeTruthy();
    expect(screen.getByText("old-thinkpad · Ubuntu 24.04 · x86_64")).toBeTruthy();
    expect(screen.getByText("4 cores · 8 GB RAM · 142 GB free")).toBeTruthy();
    expect(screen.getByText("SHA256:9f8a…4c21 (Ed25519)")).toBeTruthy();
    expect(screen.getByText("Tailscale · 100.88.14.9")).toBeTruthy();
    expect(screen.getAllByText("Waiting")).toHaveLength(5);
  });

  it("runs the five readiness checks in order after Approve, then offers the import it found", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { client, pending } = await pendingFor();
    const onImport = vi.fn();
    const loadImportHint = vi.fn(async () => ({ text: "Found Claude Code (312) and 2 live panes.", onImport }));
    const onDone = vi.fn();
    render(<PairingPanel client={client} pending={pending} onDone={onDone} onBack={vi.fn()} loadImportHint={loadImportHint} />);
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByText("Tailscale direct · 22 ms")).toBeTruthy();
    expect(screen.getByText("Checking…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Import" }));
    expect(onImport).toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1600 * 5); });
    expect(await screen.findByText("old-thinkpad is ready")).toBeTruthy();
    expect(screen.getAllByText("Done").length).toBeGreaterThanOrEqual(5);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalledWith("node-new");
  });

  // The platform never observed these facts for a real node; the card must not make them up.
  it("says Unknown for the OS version, core count and handshake the platform did not observe", async () => {
    const { client, pending } = await pendingFor();
    render(<PairingPanel client={client} pending={{ ...pending, osLabel: null, cpuCores: null, handshakeVerified: null, reachAddress: null }} onDone={vi.fn()} onBack={vi.fn()} />);
    expect(screen.getByText("Handshake unknown")).toBeTruthy();
    expect(screen.queryByText("Handshake pending")).toBeNull();
    expect(screen.getByText("old-thinkpad · Unknown OS version · x86_64")).toBeTruthy();
    expect(screen.getByText("Unknown cores · 8 GB RAM · 142 GB free")).toBeTruthy();
    expect(screen.getByText("Tailscale")).toBeTruthy();
  });

  it("Deny goes back without adding a computer", async () => {
    const { client, pending } = await pendingFor();
    const onBack = vi.fn();
    render(<PairingPanel client={client} pending={pending} onDone={vi.fn()} onBack={onBack} />);
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(onBack).toHaveBeenCalled());
    expect((await client.list()).map((node) => node.id)).not.toContain("node-new");
  });
});

describe("87.3 Computers", () => {
  it("shows capacity, reach and the one status each machine needs", async () => {
    render(<ComputeNodesList client={createComputeNodesFixtureClient({ now })} onAdd={vi.fn()} onFix={vi.fn()} />);
    expect(await screen.findByText("Computers (4)")).toBeTruthy();
    const thinkpad = screen.getByRole("article", { name: "old-thinkpad" });
    expect(within(thinkpad).getByText("Ubuntu 24.04 · Laptop · Free")).toBeTruthy();
    for (const chip of ["6.2 / 8 GB free (78%)", "PSI 0.4%", "Load 0.6 / 4c", "142 GB free"]) expect(within(thinkpad).getByText(chip)).toBeTruthy();
    expect(within(thinkpad).getByText("Tailscale · 22 ms")).toBeTruthy();
    expect(within(thinkpad).getByText("Online")).toBeTruthy();
    expect(within(thinkpad).getByText("Keep awake on AC · v0.4.0")).toBeTruthy();
    const mac = screen.getByRole("article", { name: "mac-mini-studio" });
    expect(within(mac).getByText("3 agents")).toBeTruthy();
    expect(within(mac).getByText("Pressure: normal")).toBeTruthy();
    expect(within(mac).getByText("Browser on · Update v0.4.1")).toBeTruthy();
    const build = screen.getByRole("article", { name: "build-server" });
    expect(within(build).getByText("Paused (RAM)")).toBeTruthy();
    expect(within(build).getByText("PSI some 14%")).toBeTruthy();
    expect(within(build).getByText("4.8 GB reclaimable in Needs you.")).toBeTruthy();
    const pi = screen.getByRole("article", { name: "pi5-homelab" });
    expect(within(pi).getByText("Cap: 1 agent")).toBeTruthy();
    expect(within(pi).getByText("Low-RAM mode · Browser off")).toBeTruthy();
    expect(screen.getByText("Updates keep sessions. Remove revokes keys only.")).toBeTruthy();
  });

  it("updates only a machine with a newer release, and renames through Configure", async () => {
    const client = createComputeNodesFixtureClient({ now });
    const update = vi.spyOn(client, "update");
    render(<ComputeNodesList client={client} />);
    const thinkpad = await screen.findByRole("article", { name: "old-thinkpad" });
    expect((within(thinkpad).getByRole("button", { name: "Update" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(screen.getByRole("article", { name: "mac-mini-studio" })).getByRole("button", { name: "Update" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ nodeId: "node-mac-mini", requestUpdate: true, baseRevision: 4 }));
    fireEvent.click(within(thinkpad).getByRole("button", { name: "Configure" }));
    fireEvent.change(within(thinkpad).getByRole("textbox", { name: "Computer name" }), { target: { value: "  thinkpad-x220 " } });
    fireEvent.click(within(thinkpad).getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("article", { name: "thinkpad-x220" })).toBeTruthy();
  });

  // Fault: one click removes a machine and revokes its key.
  it("removes a computer only after its name is typed", async () => {
    const client = createComputeNodesFixtureClient({ now });
    render(<ComputeNodesList client={client} />);
    const pi = await screen.findByRole("article", { name: "pi5-homelab" });
    fireEvent.click(within(pi).getByRole("button", { name: "Remove" }));
    const form = within(pi).getByTestId("remove-node");
    const confirm = within(form).getByRole("button", { name: "Remove" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(within(form).getByRole("textbox"), { target: { value: "pi5-homelab" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByRole("article", { name: "pi5-homelab" })).toBeNull());
  });

  it("shows an empty state with Add when nothing is paired", async () => {
    const onAdd = vi.fn();
    render(<ComputeNodesList client={createComputeNodesFixtureClient({ scenario: "empty" })} onAdd={onAdd} />);
    expect(await screen.findByText("No computers yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add a computer" }));
    expect(onAdd).toHaveBeenCalled();
  });
});

describe("87.4 Fix connection issues", () => {
  it("gives each problem a plain message and one fix", async () => {
    render(<FixIssuesView client={createComputeNodesFixtureClient({ now })} />);
    expect(await screen.findByText("Can't reach old-thinkpad")).toBeTruthy();
    expect(screen.getAllByTestId("compute-issue")).toHaveLength(4);
    const nat = screen.getByRole("article", { name: "Can't reach old-thinkpad" });
    expect(within(nat).getByText("Behind NAT")).toBeTruthy();
    expect(within(nat).getByText("$ matrix node tailscale on")).toBeTruthy();
    const pi = screen.getByRole("article", { name: "Browser off on pi5-homelab" });
    expect(within(pi).getByText("Low RAM (2 GB)")).toBeTruthy();
    expect(within(pi).getByText("Profile: low-ram · max_agents=1 · browser=off")).toBeTruthy();
    // Without a host to move jobs or route the browser, those fixes are not offered as working buttons.
    expect((within(pi).getByRole("button", { name: "Use Main" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Also caught: WSL pause, host-key, org policy.")).toBeTruthy();
  });

  it("re-checks a machine on Retry LAN and hands host fixes to the host", async () => {
    const onHostAction = vi.fn();
    render(<FixIssuesView client={createComputeNodesFixtureClient({ now })} onHostAction={onHostAction} />);
    const nat = await screen.findByRole("article", { name: "Can't reach old-thinkpad" });
    fireEvent.click(within(nat).getByRole("button", { name: "Retry LAN" }));
    expect(await screen.findByText(/old-thinkpad (passed its checks|still fails)/)).toBeTruthy();
    fireEvent.click(within(screen.getByRole("article", { name: "old-thinkpad is asleep" })).getByRole("button", { name: "Move jobs" }));
    expect(onHostAction).toHaveBeenCalledWith("node-thinkpad", "move_jobs");
  });

  // Review nit 2 (t1rq, 3g.8): Settings › Computers no longer hosts the 87.3 list, so Add a computer must still
  // reach it (and its Health check / Fix issues) without finishing a pairing first.
  it("reaches Your computers and Diagnostics from Add a computer without pairing", async () => {
    render(<ComputeOnboardingFlow client={createComputeNodesFixtureClient({ now })} />);
    fireEvent.click(await screen.findByRole("button", { name: "Your computers" }));
    expect(await screen.findByText("Computers (4)")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Fix issues (4)" }));
    expect(await screen.findByText("Fix connection issues")).toBeTruthy();
  });

  it("goes from Computers to Diagnostics and back inside the flow", async () => {
    render(<ComputeOnboardingFlow client={createComputeNodesFixtureClient({ now })} initial="computers" />);
    fireEvent.click(await screen.findByRole("button", { name: "Fix issues (4)" }));
    expect(await screen.findByText("Fix connection issues")).toBeTruthy();
    expect(screen.getByText("Computers / Diagnostics")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByText("Computers (4)")).toBeTruthy();
  });
});

describe("87.5 Bring your setup", () => {
  it("lists the computers to scan, every supported tool, and totals over the picked ones", async () => {
    const client = createSetupImportFixtureClient({ now });
    const create = vi.spyOn(client.runs, "create");
    render(<BringYourSetupView client={client} computerId="local" />);
    expect(await screen.findByRole("button", { name: "This computer · 6 tools found" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "old-thinkpad · 3 tools" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "Pick folder…" }) as HTMLButtonElement).disabled).toBe(true);
    expect(await screen.findAllByTestId("detected-tool")).toHaveLength(12);
    expect(screen.getByText("1,240 sessions · 14 skills · 4 MCPs")).toBeTruthy();
    expect(screen.getByText("~/.claude/projects · settings.json")).toBeTruthy();
    expect(screen.getAllByText("Not found")).toHaveLength(3);
    expect(screen.getByText("8 tools · 2,192 sessions (6 live) · 28 skills · 6 MCPs")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "Import Codex CLI" }));
    expect(screen.getByText("7 tools · 1,774 sessions (6 live) · 22 skills · 4 MCPs")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0]![0].sources).not.toContain("codex");
  });

  it("shows the empty scan and the scan error", async () => {
    render(<BringYourSetupView client={createSetupImportFixtureClient({ scenario: "empty" })} computerId="local" />);
    expect(await screen.findByText("No tools found")).toBeTruthy();
    cleanup();
    // Nothing reachable: the computers list fails first and says so.
    render(<BringYourSetupView client={createSetupImportFixtureClient({ scenario: "error" })} computerId="local" />);
    expect(await screen.findByText("Computers unavailable")).toBeTruthy();
    cleanup();
    const client = createSetupImportFixtureClient();
    client.scan = async () => { throw new Error("unavailable"); };
    render(<BringYourSetupView client={client} computerId="local" />);
    expect(await screen.findByText("Scan unavailable")).toBeTruthy();
  });
});

async function toReview(client = createSetupImportFixtureClient({ now })) {
  render(<BringYourSetupView client={client} computerId="local" />);
  fireEvent.click(await screen.findByRole("button", { name: "Preview" }));
  await screen.findByText("Review import");
  return client;
}

describe("87.6 / 87.11 Review import", () => {
  it("groups what comes over, keeps secrets local and blocks unsafe rules", async () => {
    await toReview();
    expect(screen.getByText("Live sessions (6)")).toBeTruthy();
    expect(screen.getByText("4 Herdr + 2 tmux attach live.")).toBeTruthy();
    expect(screen.getByText("MCPs & secrets (6)")).toBeTruthy();
    expect(screen.getByText("3 secrets stripped")).toBeTruthy();
    expect(screen.getByText("Skills & agents (28)")).toBeTruthy();
    expect(screen.getByText("2 conflicts")).toBeTruthy();
    expect(screen.getByText("History & projects (2,192)")).toBeTruthy();
    expect(screen.getByText("284 MB → ~/history/ on Main. 30 d as chats.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Details/ }));
    expect(screen.getByText("rule: allow sudo *: Grants root; never imported")).toBeTruthy();
  });

  // Fault: Keychain keys move into the Vault, or a conflict resolves, without the owner choosing it.
  it("sends the owner's conflict choices and keeps the Vault hand-off off unless ticked", async () => {
    const client = await toReview();
    const apply = vi.spyOn(client.runs, "apply");
    const vault = screen.getByRole("checkbox", { name: /Move 3 keys via Keychain/ }) as HTMLInputElement;
    expect(vault.checked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Conflict for review-pr.md: Keep both" }));
    fireEvent.click(screen.getByRole("button", { name: "Conflict for review-pr.md: Replace" }));
    expect(screen.getByRole("button", { name: "Conflict for review-pr.md: Skip" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await waitFor(() => expect(apply).toHaveBeenCalledWith(expect.objectContaining({ vaultHandoff: false, choices: { "item-review": "skip" } })));
  });
});

describe("87.7 Importing", () => {
  it("shows progress with checkpoints and a row per kind with Undo or Detach", async () => {
    const client = await toReview();
    const undo = vi.spyOn(client.runs, "undoItem");
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    expect(await screen.findByText("84% · 1,842 / 2,192")).toBeTruthy();
    expect(screen.getByText("Importing setup…")).toBeTruthy();
    expect(screen.getByText("Checkpoint saved")).toBeTruthy();
    expect(screen.getByText("42 skipped")).toBeTruthy();
    expect(within(screen.getByTestId("import-row-live")).getByText("6 attached · 0 restarted")).toBeTruthy();
    expect(within(screen.getByTestId("import-row-projects")).getByText("12 projects · 7 worktrees")).toBeTruthy();
    expect(within(screen.getByTestId("import-row-skills")).getByText("26 imported · 2 renamed")).toBeTruthy();
    const mcp = screen.getByTestId("import-row-mcp");
    expect(within(mcp).getByText("6 imported · 3 keys need Vault")).toBeTruthy();
    expect(within(mcp).getByText("Needs key")).toBeTruthy();
    const history = screen.getByTestId("import-row-history");
    expect(within(history).getByText("240 / 284 MB · 18 MB/s · SHA-256")).toBeTruthy();
    expect(within(history).getByText("Streaming…")).toBeTruthy();
    expect(within(screen.getByTestId("import-row-insights")).getByText("Up next")).toBeTruthy();
    expect(screen.getByText("2 corrupt lines skipped.")).toBeTruthy();
    fireEvent.click(within(screen.getByTestId("import-row-live")).getByRole("button", { name: "Detach" }));
    await waitFor(() => expect(undo).toHaveBeenCalledTimes(2));
    expect(await within(screen.getByTestId("import-row-live")).findByText("0 attached · 0 restarted")).toBeTruthy();
  });

  it("pauses and resumes the history stream at a checkpoint", async () => {
    await toReview();
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    const history = await screen.findByTestId("import-row-history");
    fireEvent.click(within(history).getByRole("button", { name: "Pause" }));
    expect(await screen.findByText("Paused at a checkpoint. Resume picks up here.")).toBeTruthy();
    fireEvent.click(within(screen.getByTestId("import-row-history")).getByRole("button", { name: "Resume" }));
    expect(await within(screen.getByTestId("import-row-history")).findByRole("button", { name: "Pause" })).toBeTruthy();
  });
});

describe("87.8 / 87.12 Welcome report", () => {
  it("summarizes the imported history with insights once the import finishes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const client = createSetupImportFixtureClient({ now, stepsToFinish: 1 });
    const onAcademy = vi.fn();
    render(<BringYourSetupView client={client} computerId="local" onAcademy={onAcademy} />);
    fireEvent.click(await screen.findByRole("button", { name: "Preview" }));
    fireEvent.click(await screen.findByRole("button", { name: "Import" }));
    await screen.findByText("84% · 1,842 / 2,192");
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    fireEvent.click(await screen.findByRole("button", { name: "Welcome report" }));
    expect(await screen.findByText("Your coding history")).toBeTruthy();
    expect(screen.getByText("1,970 sessions analyzed locally on Main computer.")).toBeTruthy();
    expect(screen.getByText("Claude 1,240 · Codex 418 · Cursor 214")).toBeTruthy();
    expect(screen.getByText("412 h")).toBeTruthy();
    expect(screen.getByText("Peak Tue–Thu · 2.4× parallel")).toBeTruthy();
    expect(screen.getByText("$1,840")).toBeTruthy();
    expect(screen.getByText("74% cache hit · list prices")).toBeTruthy();
    expect(screen.getByText("12 projects · 6 live · 3 keys needed")).toBeTruthy();
    expect(screen.getByText("OpenCode + Antigravity")).toBeTruthy();
    expect(screen.getByText("98 · 5%")).toBeTruthy();
    expect(screen.getByText("Top skills: commit (184) · pr-review (122) · tdd-loop (96)")).toBeTruthy();
    expect(screen.getByText("Repeated failure: pnpm test (38×)")).toBeTruthy();
    expect(screen.getByText("Academy ready")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Academy" }));
    expect(onAcademy).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByTestId("import-progress")).toBeTruthy();
  });
});

describe("87.9 Studio ready", () => {
  it("renders the import banner and the adopted pane header for WS-3 and WS-1 to mount", () => {
    const onReport = vi.fn();
    const onMove = vi.fn();
    const onDetach = vi.fn();
    render(<>
      <ImportDoneBanner summary={{ tools: 5, livePanes: 6, skills: 28, sessions: 1970 }} onReport={onReport} onUndo={vi.fn()} />
      <AdoptedPaneHeader multiplexer="tmux" computerName="This computer" cwd="~/projects/billing-api" onMove={onMove} onDetach={onDetach} />
    </>);
    expect(screen.getByText("Imported 5 tools · 6 live panes · 28 skills · 1,970 sessions.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Report" }));
    expect(screen.getByText("Attached · tmux")).toBeTruthy();
    expect(screen.getByText("This computer · ~/projects/billing-api")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Move engine" }));
    fireEvent.click(screen.getByRole("button", { name: "Detach" }));
    expect([onReport, onMove, onDetach].every((fn) => fn.mock.calls.length === 1)).toBe(true);
  });
});

describe("Light and Dark (87.10-87.12)", () => {
  // Fault: a hard-coded colour that only works in Light, so Dark frames render unreadable.
  it("styles section 87 with Studio tokens only", () => {
    const css = readFileSync(resolve(process.cwd(), "packages/ui/src/compute-onboarding/compute-onboarding.css"), "utf8");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    const vars = css.match(/var\(--[a-z0-9-]+/g) ?? [];
    expect(vars.length).toBeGreaterThan(20);
    expect(vars.filter((name) => !name.startsWith("var(--studio-"))).toEqual([]);
  });
});

describe("registrations", () => {
  // Figma L7.1 (t1jb on 9d3d279865): New… has no "Add a computer"; it is reached from the Computers header +, ⌘K
  // and Settings. Fault: an extra New… row that Figma's menu doesn't have.
  it("registers both surfaces, commands and Settings pages behind their own flags, with no New… entry", () => {
    const host = { openTab: vi.fn(), openSettings: vi.fn() };
    const undo = [registerComputeOnboardingStudio(host), registerSetupImportStudio(host)];
    expect(createActions.get("add-computer")).toBeUndefined();
    studioCommands.get("compute.add")!.run();
    studioCommands.get("setup-import.open")!.run();
    expect(host.openTab.mock.calls.map(([ref]) => ref.path)).toEqual(["__add-computer__", "__setup-import__"]);
    expect(settingsPages.get("add-computer")?.flag).toBe("studio_v2_compute_nodes");
    expect(settingsPages.get("bring-your-setup")?.flag).toBe("studio_v2_setup_import");
    const visible = visibleEntries(tabSurfaces.list(), (flag) => flag === "studio_v2_compute_nodes").map((s) => s.id);
    expect(visible).toContain("builtin:__add-computer__");
    expect(visible).not.toContain("builtin:__setup-import__");
    for (const remove of undo) remove();
  });
});
