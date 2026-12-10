import { expect, it, vi } from "vitest";
import { createComputerDefaultsClient, defaultComputerChoices } from "../../packages/ui/src/owned-computers/computer-defaults-client";

const NODE = "6bc45f4b-cf18-43ac-a424-c199a43511f4";
const MACHINE = "0f0e0d0c-0000-4000-8000-000000000001";

// WS-15 616f386946: GET/PUT /api/studio/computer-defaults on the owner Main gateway. Faults: an unvalidated reply
// reaching the card, a 409 indistinguishable from a failure, a write without its base revision.
it("reads and writes the owner's computer defaults, surfacing a conflict's status", async () => {
  const send = vi.fn(async (_path: string, init: RequestInit) => init.method === "GET"
    ? Response.json({ revision: 2, defaultComputer: "primary", keepAgentsRunning: true })
    : Response.json({ error: "revision_conflict" }, { status: 409 }));
  const client = createComputerDefaultsClient(send);
  await expect(client.load()).resolves.toEqual({ revision: 2, defaultComputer: "primary", keepAgentsRunning: true });
  await expect(client.save({ baseRevision: 2, defaultComputer: NODE, keepAgentsRunning: false })).rejects.toMatchObject({ status: 409 });
  const [path, init] = send.mock.calls.at(-1)!;
  expect(path).toBe("/api/studio/computer-defaults");
  expect(init.method).toBe("PUT");
  expect(JSON.parse(String(init.body))).toEqual({ baseRevision: 2, defaultComputer: NODE, keepAgentsRunning: false });
  send.mockResolvedValueOnce(Response.json({ revision: 2, defaultComputer: "main", keepAgentsRunning: true }));
  await expect(client.load()).rejects.toThrow();
});

it("offers the Main computer, then owned machines and paired nodes by durable UUID", () => {
  expect(defaultComputerChoices(
    [{ machineId: MACHINE, name: "Lab server" } as never],
    [{ id: NODE, displayName: "old-thinkpad" }],
  )).toEqual([
    { id: "primary", label: "Main computer" },
    { id: MACHINE, label: "Lab server" },
    { id: NODE, label: "old-thinkpad" },
  ]);
});
