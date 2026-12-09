import { expect, it, vi } from "vitest";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";

it("uses the supplied slot operations for node reads, workspace projects and launches", async () => {
  const request = vi.fn(async () => Response.json({}, { status: 503 }));
  const signal = new AbortController().signal;
  const listNodes = vi.fn(async () => ({ nodes: [] }));
  const listTabs = vi.fn(async () => ({ workspaces: [
    { id: "shared-workspace", scope: "project" as const, projectId: "compiler" },
    { id: "unassigned", scope: "main" as const },
    { id: "unresolved", scope: "project" as const },
  ] }));
  const spawn = vi.fn(async () => { throw new Error("slot unavailable"); });
  const client = createAgentsClient({ request, socketUrl: () => "ws://localhost" }, {
    agents: { nodes: { list: listNodes }, spawn }, terminal: { tabs: { list: listTabs } },
  });
  await expect(client.nodes.list(signal)).resolves.toEqual([]);
  const projects = await client.nodes.workspaceProjects(signal);
  expect([...projects]).toEqual([["shared-workspace", "compiler"], ["unassigned", null]]);
  const input = { target: "tab", name: "Build check", background: false, lifetime: "outlive",
    keep: false, pinSide: false, clientRequestId: "build-check" } as const;
  await expect(client.spawn(input)).rejects.toThrow();
  expect(listNodes).toHaveBeenCalledWith({}, { signal });
  expect(listTabs).toHaveBeenCalledWith({}, { signal });
  expect(spawn).toHaveBeenCalledWith(input);
  expect(request).not.toHaveBeenCalled();
});
