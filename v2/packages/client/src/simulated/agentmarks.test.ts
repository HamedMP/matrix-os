import { AgentInstallations, ComputerId, Session } from "@mos/contracts";
import { expect, test } from "vite-plus/test";

import { webTerminals } from "../local/index.ts";
import { agentTreeDemo, demoAgentInstallations } from "./agentmarks.ts";
import { createSimulatedClient } from "./index.ts";

test("lists agents for the selected computer and preserves the session tree through storage", async () => {
  const local = ComputerId.parse("cmp_this");
  const remote = ComputerId.parse("cmp_remote");
  const calls: string[] = [];
  const client = createSimulatedClient({
    storage: null,
    seed: agentTreeDemo(1_800_000_000_000),
    agentInstallations: { [local]: demoAgentInstallations },
    terminals: {
      ...webTerminals,
      listAgents: async (computerId) => {
        calls.push(computerId);
        return [{ id: "pi", installed: true, version: "0.82.1" }];
      },
    },
  });
  const localAgents = await client.listAgents(local);
  expect(localAgents.find((item) => item.id === "pi")).toEqual({ id: "pi", installed: false, version: null });
  expect(await client.listAgents(remote)).toEqual([{ id: "pi", installed: true, version: "0.82.1" }]);
  expect(calls).toEqual([remote]);
  expect(AgentInstallations.safeParse([...localAgents, { id: "pi", installed: true, version: null }]).success).toBe(
    false,
  );
  const [parent, ...children] = Session.array().parse(JSON.parse(JSON.stringify(client.snapshot().sessions)));
  expect(parent?.name).toBe("Matrix 2.0");
  expect(children.map((child) => child.parentId)).toEqual(children.map(() => parent?.id));
});
