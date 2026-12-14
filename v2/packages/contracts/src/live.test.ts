import { expect, it } from "vite-plus/test";

import { ControlMethod, LiveEdit, LiveWorld, Session, TerminalFacts } from "./index.ts";

it("accepts only scoped live edits with a valid title where required", () => {
  expect(ControlMethod.parse("live.edit")).toBe("live.edit");
  const tab = { kind: "renameTab", spaceId: "alpha", tabId: "t5", title: "Test" };
  expect(LiveEdit.parse(tab)).toEqual(tab);
  for (const title of [" ", "a\nb", "😀".repeat(41)]) expect(LiveEdit.safeParse({ ...tab, title }).success).toBe(false);
  expect(LiveEdit.safeParse({ ...tab, spaceId: "spc_live" }).success).toBe(false);
  expect(LiveEdit.safeParse({ ...tab, kind: "newTab" }).success).toBe(false);
});

it("retains live peer, program, turn and parent metadata across the bridge", () => {
  const snapshot = {
    state: "ready",
    revision: 1,
    hiddenFinished: 3,
    machineId: "studio",
    machines: [{ id: "abc", name: "desk", state: "connected" }],
    details: { t1: { turn: 8, program: "node", parentId: "ses_lead", childKind: "process" } },
  };
  expect(LiveWorld.parse(snapshot)).toMatchObject(snapshot);
  const lineage = { parentId: "ses_lead", childKind: "shell" };
  expect(
    TerminalFacts.parse({
      sessionId: "ses_child",
      title: "",
      agent: null,
      process: null,
      name: null,
      cwd: null,
      turn: 0,
      ...lineage,
    }),
  ).toMatchObject(lineage);
  expect(
    Session.parse({
      id: "ses_child",
      computerId: "cmp_this",
      projectId: null,
      kind: "terminal",
      title: "Shell",
      harness: null,
      accountId: null,
      branch: null,
      status: "idle",
      updatedAt: "2026-12-14T00:00:00Z",
      ...lineage,
    }),
  ).toMatchObject(lineage);
});
