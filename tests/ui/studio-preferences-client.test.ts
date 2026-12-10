import { expect, it, vi } from "vitest";
import { studioPreferenceClient } from "../../packages/ui/src/settings/studio-preferences-client";

// WS-15 f6ac8ae4ff: /api/studio/{cli,mcp-approvals,keybindings} on the owner's Main gateway. Faults: an unvalidated
// reply reaching a card, a write that isn't a partial change with its base revision.
it("reads and writes one owner preference through its schemas", async () => {
  const json = vi.fn(async (_path: string, init: { method: string; body?: unknown }) => init.method === "GET"
    ? { revision: 2, askWrites: true, autoReadOnly: true, coordinators: false }
    : { revision: 3, askWrites: true, autoReadOnly: true, coordinators: true });
  const client = studioPreferenceClient(json, "mcp-approvals");
  await expect(client.load()).resolves.toEqual({ revision: 2, askWrites: true, autoReadOnly: true, coordinators: false });
  await client.save({ baseRevision: 2, changes: { coordinators: true } });
  expect(json).toHaveBeenLastCalledWith("/api/studio/mcp-approvals", { method: "PUT", body: { baseRevision: 2, changes: { coordinators: true } } });
  json.mockResolvedValueOnce({ revision: 2, askWrites: "yes" } as never);
  await expect(client.load()).rejects.toThrow();
  await expect(client.save({ baseRevision: 2, changes: {} })).rejects.toThrow();
});
