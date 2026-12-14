import type { ComputersState } from "@mos/client";
import { ComputerId, LiveWorld, SessionId } from "@mos/contracts";
import { expect, it } from "vite-plus/test";

import { peerComputers, peerTerminals } from "./live-machines";
import { liveFacts, orderedTree } from "./live-model";

const computerId = ComputerId.parse("cmp_0123abcd");
const id = (addr: string) => SessionId.parse(`ses_live-0123abcd-default-${addr}`);
const terminal = (address: string, parent: string | null = null) => ({
  address,
  sessionId: id(address),
  name: null,
  title: "node",
  where: "Studio / Review",
  cwd: "/src",
  parent,
  agent: null,
});
const world = {
  ...LiveWorld.parse({
    state: "ready",
    revision: 5,
    spaces: [
      {
        id: "sp1",
        name: "Studio",
        folder: "/src",
        tabs: ["t6", "t3"].map((address) => ({
          id: address,
          name: address === "t6" ? "Review" : "Build",
          layout: { kind: "pane", address },
          terminals: [address],
        })),
      },
    ],
    terminals: [terminal("t3"), terminal("t6"), terminal("t4", "t5"), terminal("t5", "t6")],
  }),
  machineId: "permanent",
  details: { t6: { turn: 15, program: "codex", childKind: "agent" as const, parentId: null } },
};
const state: ComputersState = {
  loaded: true,
  joins: {},
  tunnels: { [computerId]: { computerId, state: "online", problem: null } },
  computers: [
    { id: computerId, host: "studio", name: "Build server", os: "linux", arch: "x64", addedAt: "2026-12-14T00:00:00Z" },
  ],
  live: { [computerId]: { world, receivedAt: "2026-12-14T00:00:00Z" } },
};

it("keeps document order and nests children of mounted and saved terminals together", () => {
  const rows = orderedTree(
    ["t4", "t3", "t6", "t5"].map((address) => ({ sessionIds: [id(address)] })),
    state,
  );
  expect(rows.map((row) => [row.sessionIds[0], row.depth])).toEqual([
    [id("t6"), 0],
    [id("t5"), 1],
    [id("t4"), 2],
    [id("t3"), 0],
  ]);
  expect(rows[1]?.parentId).toBe(id("t6"));
  expect(rows[1]?.childKind).toBe("process");
  expect(liveFacts(state).get(id("t6"))).toMatchObject({ name: "Review", turn: 15, cwd: "/src" });
  expect(liveFacts(state, "cmp_elsewhere").size).toBe(0);
});

it("does not lose malformed cycles or orphan Matrix sessions", () => {
  const rows = orderedTree(
    [
      { sessionIds: [id("ta")], parentId: id("tb") },
      { sessionIds: [id("tb")], parentId: id("ta") },
      { sessionIds: [id("tc")], parentId: id("tz") },
    ],
    state,
  );
  expect(rows.map((row) => row.sessionIds[0])).toEqual([id("tc"), id("ta"), id("tb")]);
});

it("routes qualified addresses by permanent machine identity, never a matching display name", () => {
  const source = {
    ...world,
    machineId: "other",
    machines: [
      { name: "studio", id: "wrong", state: "connected" as const },
      { name: "desk", id: "permanent", state: "connected" as const },
    ],
  };
  const peers = peerComputers(state, source);
  expect(peers[0]?.spaces).toHaveLength(0);
  expect(peers[1]?.spaces[0]?.id).toBe("spc_live-0123abcd-sp1");
  const targets = peerTerminals(state, source);
  expect(targets.get("studio/t6")).toBeUndefined();
  expect(targets.get("desk/t6")).toBe(id("t6"));
  expect(peerTerminals({ ...state, tunnels: {} }, source).size).toBe(0);
});
