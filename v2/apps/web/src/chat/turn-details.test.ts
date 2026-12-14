import { ToolCall } from "@mos/contracts";
import { expect, test } from "vite-plus/test";

import type { WorkEntry } from "./timeline";
import { turnEdits, turnPlan } from "./turn-details";

const tool = (name: string, preview: unknown, status = "completed"): WorkEntry => ({
  kind: "tool",
  id: "itm_edit",
  call: ToolCall.parse({
    name,
    status,
    title: name,
    outputBytes: 0,
    id: "itm_edit",
    turnId: "trn_edit",
    sessionId: "ses_chat",
    type: "tool_call",
    inputPreview: typeof preview === "string" ? preview : JSON.stringify(preview),
  }),
});

test("groups successful edits without reporting failed or incomplete calls as changes", () => {
  const replace = { file_path: "a", old_string: "A\n", new_string: "B\nC\n" };
  const result = turnEdits([
    tool("Edit", replace),
    tool("Edit", replace, "failed"),
    tool("Edit", '{"file_path":"x"'),
    tool("fileChange", [{ path: "a", kind: { type: "update" }, diff: "--- a\n+++ b\n@@ -1 +1 @@\n-B\n+D\n" }]),
  ]);
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ path: "a", additions: 3, deletions: 2 });
});

test("a later empty plan clears an earlier list, pending writes never replace it", () => {
  const todos = [{ content: "Run tests", status: "pending" }];
  const wrote = tool("TodoWrite", { todos });
  expect(turnPlan([wrote, tool("TodoWrite", { todos: [] }, "running")])).toMatchObject(todos);
  expect(turnPlan([wrote, tool("TodoWrite", { todos: [] })])).toEqual([]);
});
