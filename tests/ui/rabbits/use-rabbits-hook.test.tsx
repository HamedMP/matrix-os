// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RabbitSummarySchema } from "../../../packages/contracts/src/rabbits/index.js";
import type { RabbitsClient } from "../../../packages/ui/src/rabbits/rabbits-client.js";
import { useRabbits, type RabbitComputerSource } from "../../../packages/ui/src/rabbits/use-rabbits.js";

afterEach(cleanup);
const at = new Date().toISOString();
const rabbit = (id: string, name: string) => RabbitSummarySchema.parse({ rabbitId: id, handle: name.toLowerCase(), name, career: "Assistant", isMatrixRabbit: false,
  scope: "personal", look: { colour: "sky", ears: "up", eyes: "pill", accessory: "none" }, status: { state: "idle", asOf: at },
  home: { computerId: null, label: "Main", kind: "matrix" }, today: { kind: "unknown" }, revision: 1, createdAt: at, updatedAt: at });
const computer = (id: string, rabbits: ReturnType<typeof rabbit>[]): RabbitComputerSource => ({
  id, label: id, client: { list: vi.fn(async () => ({ rabbits, nextCursor: null, asOf: at })) } as unknown as RabbitsClient,
});

describe("useRabbits", () => {
  it("drops a computer's rabbits when the host stops listing it", async () => {
    const main = computer("main", [rabbit("bot_aaaaaaaaaaaaaaaa", "Pixel")]);
    const lab = computer("lab", [rabbit("bot_bbbbbbbbbbbbbbbb", "Scout")]);
    const { result, rerender } = renderHook(({ computers }) => useRabbits(computers), { initialProps: { computers: [main, lab] } });
    await waitFor(() => expect(result.current.rabbits.map((entry) => entry.name).sort()).toEqual(["Pixel", "Scout"]));
    rerender({ computers: [main] });
    await waitFor(() => expect(result.current.rabbits.map((entry) => entry.name)).toEqual(["Pixel"]));
    expect(result.current.slices.map((slice) => slice.computerId)).toEqual(["main"]);
  });
});
