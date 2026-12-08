import { describe, expect, it, vi } from "vitest";
import { activeComputerOnly } from "../../desktop/src/main/browser-router/active-computer";

/**
 * Codex r2 P0: the platform routes by the credential's runtime before the requested
 * one, so a routed Browser tab for computer B opened while A is active would browse
 * through A. Until WS-3's per-computer credentials land, only the active computer
 * may be routed; anything else fails closed.
 */
describe("WS-9 routed Browser targets only the active computer", () => {
  it("routes the active computer", async () => {
    const partitionFor = vi.fn(async (slot: string) => `persist:routed-${slot}`);
    const routed = activeComputerOnly({ partitionFor }, () => "primary");
    await expect(routed.partitionFor("primary")).resolves.toBe("persist:routed-primary");
  });

  it("refuses another computer without asking for a route", async () => {
    const partitionFor = vi.fn(async (slot: string) => `persist:routed-${slot}`);
    const routed = activeComputerOnly({ partitionFor }, () => "primary");
    await expect(routed.partitionFor("work")).rejects.toThrow(/active computer/);
    expect(partitionFor).not.toHaveBeenCalled();
  });

  it("refuses everything while signed out", async () => {
    const partitionFor = vi.fn(async (slot: string) => `persist:routed-${slot}`);
    const routed = activeComputerOnly({ partitionFor }, () => null);
    await expect(routed.partitionFor("primary")).rejects.toThrow();
    expect(partitionFor).not.toHaveBeenCalled();
  });
});
