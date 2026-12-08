import { Kysely } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { describe, expect, it, vi } from "vitest";
import { createViewWatchdog, stopSandboxedView } from "../../packages/ui/src/view-host";
import { ViewSlotRepository } from "../../packages/gateway/src/views/slot-repository";
import { listViews } from "../../packages/gateway/src/views/registry";
import { viewPickerSections } from "../../packages/ui/src/view-picker/model";

function fakeTimers() {
  const timers = new Map<number, () => void>();
  let next = 0;
  return {
    setTimer: (callback: () => void) => { timers.set(++next, callback); return next; },
    clearTimer: (handle: unknown) => { timers.delete(handle as number); },
    fire: () => { const [id, callback] = [...timers][0] ?? []; if (id) { timers.delete(id); callback!(); } },
    count: () => timers.size,
  };
}

describe("sandboxed view watchdog (B5)", () => {
  it("unloads a view after 2 missed heartbeats, once", () => {
    const timers = fakeTimers();
    const onStop = vi.fn();
    const watchdog = createViewWatchdog({ onStop, ...timers });
    timers.fire();
    watchdog.beat();
    timers.fire();
    expect(onStop).not.toHaveBeenCalled();
    timers.fire();
    expect(onStop).toHaveBeenCalledWith("unresponsive");
    watchdog.crash();
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(timers.count()).toBe(0);
  });

  it("stops at once on a crash, and never after the host disposed it", () => {
    const timers = fakeTimers();
    const onStop = vi.fn();
    createViewWatchdog({ onStop, ...timers }).crash();
    expect(onStop).toHaveBeenCalledWith("crashed");
    const quiet = vi.fn();
    const other = createViewWatchdog({ onStop: quiet, ...timers });
    other.dispose();
    other.crash();
    expect(quiet).not.toHaveBeenCalled();
  });

  // E5: a crash falls back to Studio with a notice; 3 crashes -> crashed, out of the picker.
  it("falls back, reports, and the third crash takes the view out of the picker", async () => {
    const pglite = await KyselyPGlite.create();
    const kysely = new Kysely<any>({ dialect: pglite.dialect });
    const repo = new ViewSlotRepository(kysely);
    await repo.bootstrap();
    const launchDefault = vi.fn();
    const notify = vi.fn();
    const stop = () => stopSandboxedView({ viewId: "view:a.main", title: "Agents first", launchDefault, notify, report: async (id) => ({ crashed: await repo.recordCrash("u1", id) }) });
    await stop(); await stop();
    expect(notify).toHaveBeenLastCalledWith("Agents first stopped responding, so Matrix opened your default view.");
    await stop();
    expect(launchDefault).toHaveBeenCalledTimes(3);
    expect(notify.mock.calls.at(-1)![0]).toContain("turned it off");
    const view = { id: "view:a.main", title: "Agents first", description: "d", icon: "app", tier: "sandboxed" as const, publisher: "x", publisherVerified: false, version: "1.0.0", enabled: true, isDefault: false, permissions: [], state: "ready" as const, skin: false };
    const list = await listViews({ disabled: async () => new Set(), installed: async () => ({ items: [view], excluded: [] }), crashed: () => repo.crashed("u1") });
    expect(list.items.find((item) => item.id === "view:a.main")?.state).toBe("crashed");
    expect(viewPickerSections(list).flatMap((section) => section.rows).map((row) => row.id)).not.toContain("view:a.main");
    await kysely.destroy();
  });
});
