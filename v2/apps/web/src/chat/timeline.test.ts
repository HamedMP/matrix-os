import { emptyChat } from "@mos/client/chat";
import { Item, Turn } from "@mos/contracts";
import { describe, expect, test } from "vite-plus/test";

import { approvalQuestion, toolLabel } from "./tool-label";
import { deriveTurns, formatDuration, workSummary } from "./timeline";

const turn = (status: Turn["status"], endedAt: string | null) =>
  Turn.parse({
    id: "trn_one",
    sessionId: "ses_one",
    selection: { harness: "codex", accountId: "acc_local", model: "gpt-6-luna", effort: "low" },
    status,
    startedAt: "2026-12-14T10:00:00.000Z",
    endedAt,
    failure: null,
    usage: null,
  });
const base = { sessionId: "ses_one", turnId: "trn_one" };
const items = Item.array().parse([
  { ...base, id: "itm_q", type: "user_message", text: "Fix the tests" },
  { ...base, id: "itm_a1", type: "assistant_message", text: "Looking at the failures." },
  {
    ...base,
    id: "itm_t1",
    type: "tool_call",
    name: "Bash",
    title: "Bash",
    status: "completed",
    inputPreview: JSON.stringify({ command: "bun run test" }),
    outputBytes: 10,
  },
  {
    ...base,
    id: "itm_t2",
    type: "tool_call",
    name: "Read",
    title: "Read",
    status: "completed",
    inputPreview: JSON.stringify({ file_path: "/home/me/app/src/a.ts" }),
    outputBytes: 10,
  },
  { ...base, id: "itm_a2", type: "assistant_message", text: "Fixed: the timer started early." },
]);

describe("turn timeline", () => {
  test("a finished turn folds its work and keeps the last answer outside", () => {
    const [view] = deriveTurns({ ...emptyChat, turns: [turn("completed", "2026-12-14T10:03:12.000Z")], items });
    expect(view?.prompt).toBe("Fix the tests");
    expect(view?.answer?.text).toBe("Fixed: the timer started early.");
    expect(view?.work.map((entry) => entry.kind)).toEqual(["note", "tool", "tool"]);
    expect(view?.steps).toBe(2);
    expect(view && workSummary(view)).toBe("Worked for 3m 12s");
  });

  test("while running, text after the last tool streams as the answer", () => {
    const [view] = deriveTurns({ ...emptyChat, turns: [turn("running", null)], items });
    expect(view?.running).toBe(true);
    expect(view?.answer?.id).toBe("itm_a2");
    const [early] = deriveTurns({ ...emptyChat, turns: [turn("running", null)], items: items.slice(0, 4) });
    expect(early?.answer).toBeNull();
    expect(early?.work).toHaveLength(3);
  });

  test("a stopped turn says so", () => {
    const [view] = deriveTurns({ ...emptyChat, turns: [turn("interrupted", "2026-12-14T10:00:04.000Z")], items });
    expect(view && workSummary(view)).toBe("You stopped after 4s");
  });

  test("tool rows read like the design", () => {
    const [, , bash, read] = items;
    expect(bash?.type === "tool_call" && toolLabel(bash)).toEqual({
      kind: "command",
      verb: "Ran",
      detail: "bun run test",
    });
    expect(read?.type === "tool_call" && toolLabel(read)).toEqual({
      kind: "read",
      verb: "Read",
      detail: "~/app/src/a.ts",
    });
    expect(approvalQuestion("update src/a.ts")).toBe("Allow these file changes?");
    expect(approvalQuestion("rm -rf dist")).toBe("Run this command?");
    expect(formatDuration(3_725_000)).toBe("1h 2m");
  });
});
