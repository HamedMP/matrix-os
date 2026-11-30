import { expect, it } from "vitest";
import { mergeProjectArchiveUndo } from "../../desktop/src/renderer/src/features/work/work-rail/archive-undo";

const batch = { projectId: "project_design", projectName: "Design", skippedCount: 0 };
const first = { chatId: "chat_old", revision: 2 };
const second = { chatId: "chat_new", revision: 4 };

it("replaces an older archive action in the same project", () => {
  const previous = mergeProjectArchiveUndo(null, { ...batch, actionId: "first-action", archived: [first] });
  const next = mergeProjectArchiveUndo(previous, { ...batch, actionId: "second-action", archived: [second] });
  expect(next.chats).toEqual([second]);
  expect(next.label).toBe("Archived 1 chats in Design");
});

it("merges retries of the same action and keeps the latest committed revision", () => {
  const previous = mergeProjectArchiveUndo(null, { ...batch, actionId: "same-action", archived: [first] });
  const next = mergeProjectArchiveUndo(previous, { ...batch, actionId: "same-action", archived: [{ ...first, revision: 3 }, second], skippedCount: 1 });
  expect(next.chats).toEqual([{ ...first, revision: 3 }, second]);
  expect(next.label).toBe("Archived 2 chats in Design; 1 running skipped");
});
