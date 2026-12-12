// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClientFlags } from "../../packages/client/src/flags.js";
import type { StudioV2Flag } from "../../packages/contracts/src/public-api/index.js";

// User outcome: on Web Desktop and Web Canvas, "Open Rabbits" and "New rabbit" appear in the command palette exactly
// while WS-2's `system.describe` flags say studio_v2 + studio_v2_rabbits are on, and leave when either turns off.
// Fault caught: the old stub inferred the flag from an /api/rabbits probe and never removed the commands.

const { openWindow } = vi.hoisted(() => ({ openWindow: vi.fn() }));
vi.mock("@/hooks/useWindowManager", () => ({ useWindowManager: { getState: () => ({ openWindow }) } }));
vi.mock("@/components/desktop/ws9-builtins", () => ({ registerBuiltinSurface: vi.fn() }));
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "http://gateway.test" }));

afterEach(() => { openWindow.mockClear(); vi.resetModules(); });

async function load() {
  const { useCommandStore } = await import("../../shell/src/stores/commands.js");
  const builtin = await import("../../shell/src/components/rabbits/rabbits-builtin.js");
  const ids = () => [...useCommandStore.getState().commands.keys()].filter((id) => id.includes("rabbit"));
  return { builtin, ids, useCommandStore };
}

describe("Web Rabbits commands follow WS-2 client.flags (stub audit)", () => {
  it("registers only while both flags are on, and removes them when one turns off", async () => {
    let values: Partial<Record<StudioV2Flag, boolean>> = { studio_v2: true, studio_v2_rabbits: false };
    const flags = createClientFlags(async () => values);
    const { builtin, ids } = await load();
    const stop = builtin.registerRabbitsShellCommand(flags);
    await flags.refresh();
    expect(ids()).toEqual([]);
    values = { studio_v2: true, studio_v2_rabbits: true };
    await flags.refresh();
    expect(ids()).toEqual(["action:open-rabbits", "action:new-rabbit"]);
    values = { studio_v2: false, studio_v2_rabbits: true };
    await flags.refresh();
    expect(ids()).toEqual([]);
    stop();
  });

  it("stays hidden before the first describe answer (fail closed)", async () => {
    const flags = createClientFlags(() => new Promise(() => undefined));
    const { builtin, ids } = await load();
    const stop = builtin.registerRabbitsShellCommand(flags);
    expect(ids()).toEqual([]);
    stop();
  });

  it("routes the New rabbit palette action to conversational creation only after the user invokes it", async () => {
    const flags = createClientFlags(async () => ({ studio_v2: true, studio_v2_rabbits: true }));
    const { builtin, useCommandStore } = await load();
    const openAgentCreation = vi.fn();
    const stop = builtin.registerRabbitsShellCommand(flags, openAgentCreation);
    await flags.refresh();
    expect(openAgentCreation).not.toHaveBeenCalled();
    useCommandStore.getState().commands.get("action:new-rabbit")!.execute();
    expect(openAgentCreation).toHaveBeenCalledOnce();
    expect(openWindow).not.toHaveBeenCalled();
    stop();
  });
});
