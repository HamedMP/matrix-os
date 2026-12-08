import { Hono } from "hono";
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { startDiscovery } from "../../../packages/gateway/src/startup/discovery.js";
import { createEnvDiscoveryFeatureGate } from "../../../packages/gateway/src/discovery/feature-gate.js";
import { sql } from "kysely";
import { InterviewService } from "../../../packages/gateway/src/discovery/interview-service.js";
import { SessionService } from "../../../packages/gateway/src/discovery/session-service.js";
import { DISCOVERY_HOST_KEY_PATH } from "../../../packages/gateway/src/discovery/host-key.js";
import { createTestDb, headerActor, req, staticGate } from "./helpers.js";

describe("startDiscovery", () => {
  it("fails registration without an owner id", async () => {
    await expect(startDiscovery({ kysely: null, ownerId: "", hostLabel: "x" })).rejects.toThrow("ownerId");
  });

  it("answers 503 (never 404) when the owner database is missing", async () => {
    const runtime = await startDiscovery({ kysely: null, ownerId: "o", hostLabel: "x", gate: staticGate("all") });
    const app = new Hono().route("/api/discovery", runtime.routes);
    const res = await app.request(req("/api/discovery/programmes"));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "unavailable" });
  });

  it("leaves no timers behind after close()", async () => {
    vi.useFakeTimers();
    try {
      const handle = await createTestDb();
      const baseline = vi.getTimerCount();
      const runtime = await startDiscovery({ kysely: handle.db, ownerId: "o", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor });
      expect(vi.getTimerCount()).toBe(baseline + 1);
      await runtime.close();
      expect(vi.getTimerCount()).toBe(baseline);
      await handle.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not start another sweep while one part is still running after the other failed", async () => {
    const handle = await createTestDb();
    let release!: () => void;
    const held = new Promise<number>((resolve) => { release = () => resolve(0); });
    const sweepExpired = vi.spyOn(SessionService.prototype, "sweepExpired").mockImplementation(() => held);
    const warnings: string[] = [];
    const runtime = await startDiscovery({ kysely: handle.db, ownerId: "o", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, sweepIntervalMs: 10, warn: (event) => { warnings.push(event); } });
    try {
      // Event pruning now fails on every run.
      await sql`DROP TABLE discovery_event_watermarks, discovery_events`.execute(handle.db);
      await vi.waitFor(() => expect(warnings).toContain("discovery_event_prune_failed"));
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(sweepExpired).toHaveBeenCalledTimes(1);
      expect(warnings).toEqual(["discovery_event_prune_failed"]);
      release();
      // Once both parts have settled the next tick sweeps again.
      await vi.waitFor(() => expect(sweepExpired.mock.calls.length).toBeGreaterThan(1));
    } finally {
      release();
      await runtime.close();
      sweepExpired.mockRestore();
      await handle.destroy();
    }
  });

  it("warns for each part of the sweep that fails", async () => {
    const handle = await createTestDb();
    const sweepExpired = vi.spyOn(SessionService.prototype, "sweepExpired").mockRejectedValue(new Error("boom"));
    const warnings: string[] = [];
    const runtime = await startDiscovery({ kysely: handle.db, ownerId: "o", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, sweepIntervalMs: 10, warn: (event) => { warnings.push(event); } });
    try {
      await sql`DROP TABLE discovery_event_watermarks, discovery_events`.execute(handle.db);
      await vi.waitFor(() => expect(new Set(warnings)).toEqual(new Set(["discovery_event_prune_failed", "discovery_session_sweep_failed"])));
    } finally {
      await runtime.close();
      sweepExpired.mockRestore();
      await handle.destroy();
    }
  });

  it("shows completions and reconciles reminders on the retention timer, and warns when either fails", async () => {
    const handle = await createTestDb();
    const disclose = vi.spyOn(SessionService.prototype, "discloseCompletions").mockRejectedValue(new Error("boom"));
    const reconcile = vi.spyOn(InterviewService.prototype, "reconcileReminders").mockRejectedValue(new Error("boom"));
    const warnings: string[] = [];
    const runtime = await startDiscovery({ kysely: handle.db, ownerId: "o", hostLabel: "x", gate: staticGate("all"), resolveActor: headerActor, sweepIntervalMs: 10, warn: (event) => { warnings.push(event); } });
    try {
      await vi.waitFor(() => expect(new Set(warnings)).toEqual(new Set(["discovery_completion_disclosure_failed", "discovery_reminder_reconcile_failed"])));
      expect(disclose.mock.calls[0]?.[0]).toBeInstanceOf(Date);
      expect(reconcile.mock.calls[0]?.[0]).toBeInstanceOf(Date);
    } finally {
      await runtime.close();
      disclose.mockRestore();
      reconcile.mockRestore();
      await handle.destroy();
    }
  });

  it("sweeps stale host-key temps on the retention timer without loading a key", async () => {
    const handle = await createTestDb();
    const homePath = await mkdtemp(join(tmpdir(), "discovery-startup-"));
    const path = join(homePath, `${DISCOVERY_HOST_KEY_PATH}.000000000001.tmp`);
    const runtime = await startDiscovery({ kysely: handle.db, ownerId: "o", hostLabel: "x", homePath, sweepIntervalMs: 20 });
    try {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, "temp", { mode: 0o600 });
      const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
      await utimes(path, old, old);
      await vi.waitFor(() => expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" }));
      await expect(stat(join(homePath, DISCOVERY_HOST_KEY_PATH))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await runtime.close();
      await handle.destroy();
      await rm(homePath, { recursive: true, force: true });
    }
  });

  it("reads the MATRIX_FLAGS dev override, failing closed when unset", async () => {
    expect(await createEnvDiscoveryFeatureGate({}).isEnabled("studio_v2")).toBe(false);
    expect(await createEnvDiscoveryFeatureGate({ MATRIX_FLAGS: "all" }).isEnabled("discover_voice")).toBe(true);
    expect(await createEnvDiscoveryFeatureGate({ MATRIX_FLAGS: "all,-discover_voice" }).isEnabled("discover_voice")).toBe(false);
    expect(await createEnvDiscoveryFeatureGate({ MATRIX_FLAGS: "studio_v2, studio_v2_discover" }).isEnabled("studio_v2_discover")).toBe(true);
    // A flag is on only when its parents are.
    expect(await createEnvDiscoveryFeatureGate({ MATRIX_FLAGS: "studio_v2_discover,discover_voice" }).isEnabled("discover_voice")).toBe(false);
    expect(await createEnvDiscoveryFeatureGate({ MATRIX_FLAGS: "all,-studio_v2_discover" }).isEnabled("discover_capture")).toBe(false);
  });
});
