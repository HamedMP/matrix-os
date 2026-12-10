import { describe, expect, it, vi } from "vitest";
import type { ProviderHarnessDiscovery } from "@matrix-os/contracts";
import { harnessCatalogRows, setHarnessPathAndRefresh } from "../../packages/ui/src/agents-providers/harness-catalog-rows";
import { ProviderSettingsTransportError } from "../../packages/ui/src/agents-providers/provider-settings-controller";

// WS-15 93.7 contract (2798 §3.5.1, merged a95ddeddd1): Found = version · path from local discovery, extra discovered
// harnesses get rows, statuses of known harnesses stay the 93.6 statuses. Faults: Found without the path; Cursor/ACP
// rows dropped; a known harness's status re-derived differently from 93.6.
const discovery = (over: Partial<ProviderHarnessDiscovery> = {}): ProviderHarnessDiscovery => ({
  state: "ready", revision: 4, canSetPath: true,
  harnesses: [
    { id: "claude", displayName: "Claude Code", binary: { state: "found", version: "2.1.4", pathLabel: "~/.local/bin", source: "path" }, overrideSet: false, models: { count: 6, live: true } },
    { id: "codex", displayName: "Codex", binary: { state: "not_found_on_path" }, overrideSet: false },
    { id: "cursor", displayName: "Cursor", binary: { state: "found", version: null, pathLabel: "/usr/local/bin", source: "common" }, overrideSet: false },
    { id: "acp:gemini", displayName: "Gemini (ACP)", binary: { state: "checking" }, overrideSet: false },
  ],
  ...over,
});
const routeRows = [
  { id: "claude_default", harness: "claude" as const, name: "Claude Code", status: "Needs sign-in", expanded: false },
  { id: "catalog:codex", harness: "codex" as const, name: "Codex", status: "Not installed", expanded: false },
];

describe("93.7 rows from harness discovery", () => {
  it("shows version · path, keeps 93.6 statuses and adds discovered harnesses", () => {
    const rows = harnessCatalogRows(routeRows, new Map(), discovery());
    expect(rows.map((row) => row.name)).toEqual(["Claude Code", "Codex", "Cursor", "Gemini (ACP)"]);
    expect(rows[0]).toMatchObject({ discovery: { state: "found", version: "2.1.4", pathLabel: "~/.local/bin" }, models: { state: "live", count: 6 }, status: "Needs sign-in" });
    expect(rows[1]).toMatchObject({ id: "codex", discovery: { state: "not_found_on_path" }, status: "Not installed" });
    expect(rows[2]).toMatchObject({ id: "cursor", mark: { letter: "C" }, discovery: { state: "found", pathLabel: "/usr/local/bin" }, status: "Found" });
    expect(rows[3]).toMatchObject({ id: "acp:gemini", discovery: { state: "checking" }, status: "Checking" });
  });

  // QA 9d3d279865: discovery said 'not found on PATH' for harnesses the snapshot has installed (OpenCode Ready). An
  // installed harness never reads 'Not found on PATH'; the snapshot's install wins for that row.
  it("keeps an installed harness found when discovery misses it", () => {
    const facts = new Map([["claude_default", { installState: "installed" as const, version: "2.0", modelCount: 3 }]]);
    const missing = discovery({ harnesses: [{ id: "claude", displayName: "Claude Code", binary: { state: "not_found_on_path" }, overrideSet: false }] });
    const [row] = harnessCatalogRows(routeRows.slice(0, 1), facts, missing);
    // WS-15: 'Found' means active discovery passed; this row is installed per the snapshot, path unverified.
    expect(row).toMatchObject({ id: "claude", discovery: { state: "installed", version: "2.0" }, models: { state: "live", count: 3 } });
  });

  // QA 9d3d279865 (owner prefix): discovery found OpenCode but reports no model count; the snapshot's live count stays.
  it("keeps the snapshot's model count where discovery has none", () => {
    const facts = new Map([["claude_default", { installState: "installed" as const, version: "2.0", modelCount: 13 }]]);
    const found = discovery({ harnesses: [{ id: "claude", displayName: "Claude Code", binary: { state: "found", version: "1.19.6", pathLabel: "Runtime bin", source: "runtime" }, overrideSet: false }] });
    const [row] = harnessCatalogRows(routeRows.slice(0, 1), facts, found);
    expect(row).toMatchObject({ discovery: { state: "found", version: "1.19.6", pathLabel: "Runtime bin" }, models: { state: "live", count: 13 } });
  });

  // WS-15 safety opt-in (3529bd37cc): a blocked executable is its own state ('Found, but not used…' in the table),
  // never 'Installed · path unverified' and never 'Found'; an extra blocked harness reads 'Not used'.
  it("maps blocked executables to the blocked state", () => {
    const facts = new Map([["claude_default", { installState: "installed" as const, version: "2.0", modelCount: 3 }]]);
    const blocked = discovery({ harnesses: [
      { id: "claude", displayName: "Claude Code", binary: { state: "blocked", reason: "unsafe_location" }, overrideSet: false },
      { id: "cursor", displayName: "Cursor", binary: { state: "blocked", reason: "unsafe_location" }, overrideSet: false },
    ] });
    const rows = harnessCatalogRows(routeRows.slice(0, 1), facts, blocked);
    expect(rows[0]).toMatchObject({ id: "claude", discovery: { state: "blocked" }, status: "Needs sign-in" });
    expect(rows[1]).toMatchObject({ id: "cursor", discovery: { state: "blocked" }, status: "Not used" });
  });

  // WS-15 (753b33c6ab): 'Found' means discovery found it; a snapshot-only install is 'Installed · path unverified'.
  it("falls back to the snapshot when discovery is unavailable", () => {
    const facts = new Map([["claude_default", { installState: "installed" as const, version: "2.0", modelCount: 3 }]]);
    const rows = harnessCatalogRows(routeRows.slice(0, 1), facts, discovery({ state: "unavailable", harnesses: [] }));
    expect(rows).toEqual([expect.objectContaining({ id: "claude_default", discovery: { state: "installed", version: "2.0" }, models: { state: "live", count: 3 } })]);
  });

  // QA c12cf3d727 (qa18): discovery hadn't arrived and Pi/Hermes/OpenClaw (snapshot 'unknown') read 'Checking…' in
  // Found and Models next to a settled 'Not installed'. 'Checking…' only while a check runs; otherwise it settles.
  // Fault: a spinner that never ends when the discovery read is slow or fails (the 93.6 fault of 179638d5f5, in 93.7).
  it("shows Checking for snapshot-unknown rows only while a check runs", () => {
    const facts = new Map([["catalog:codex", { installState: "unknown" as const, modelCount: null }]]);
    const [running] = harnessCatalogRows(routeRows.slice(1), facts, undefined, { checking: true });
    expect(running).toMatchObject({ discovery: { state: "checking" }, models: { state: "discovering" } });
    const [settled] = harnessCatalogRows(routeRows.slice(1), facts, undefined, { checking: false });
    expect(settled).toMatchObject({ discovery: { state: "unknown" }, models: { state: "unknown" }, status: "Not installed" });
  });

  it("keeps Checking while discovery itself reports it is checking", () => {
    const facts = new Map([["catalog:codex", { installState: "unknown" as const, modelCount: null }]]);
    const [row] = harnessCatalogRows(routeRows.slice(1), facts, discovery({ state: "checking", harnesses: [] }), { checking: false });
    expect(row).toMatchObject({ discovery: { state: "checking" } });
  });
});

describe("Set path", () => {
  it("saves at the discovery revision, then refreshes", async () => {
    const setHarnessPath = vi.fn(async () => ({ revision: 5 }));
    const refresh = vi.fn(async () => undefined);
    await expect(setHarnessPathAndRefresh({ setHarnessPath }, discovery(), refresh, "codex", "/opt/codex/bin/codex")).resolves.toBe(true);
    expect(setHarnessPath).toHaveBeenCalledWith("codex", { baseRevision: 4, path: "/opt/codex/bin/codex" });
    expect(refresh).toHaveBeenCalled();
  });

  it("refreshes after a stale revision and reports it didn't save", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const refresh = vi.fn(async () => undefined);
    const setHarnessPath = vi.fn(async () => { throw new ProviderSettingsTransportError("revision_conflict"); });
    await expect(setHarnessPathAndRefresh({ setHarnessPath }, discovery(), refresh, "codex", "/x")).resolves.toBe(false);
    expect(refresh).toHaveBeenCalled();
  });
});
