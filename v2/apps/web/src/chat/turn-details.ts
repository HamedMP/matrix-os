import type { ToolCall } from "@mos/contracts";
import type { DiffViewFile } from "@mos/ui/components/diff-view";
import { z } from "zod";

import type { WorkEntry } from "./timeline";

const replacement = z.object({ old_string: z.string(), new_string: z.string() });
const file = z.object({ file_path: z.string().min(1) });
const edit = file.extend(replacement.shape);
const multi = file.extend({ edits: replacement.array() });
const changes = z.array(
  z.object({
    path: z.string().min(1),
    kind: z.object({ type: z.enum(["add", "update", "delete"]), move_path: z.string().nullish() }),
    diff: z.string(),
  }),
);
const todos = z.object({
  todos: z
    .array(
      z.object({
        content: z.string().trim().min(1),
        status: z.enum(["completed", "in_progress", "pending"]),
      }),
    )
    .min(1),
});

const parsed = (preview: string) => {
  try {
    const value: unknown = JSON.parse(preview);
    return value;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return null;
  }
};

const split = (value: string) => (value ? value.replace(/\n$/, "").split("\n") : []);

const hunk = ({ old_string, new_string }: z.infer<typeof replacement>) => [
  ...split(old_string).map((line) => "-" + line),
  ...split(new_string).map((line) => "+" + line),
];

const previews = (call: ToolCall) => {
  const input = parsed(call.inputPreview);
  if (call.name === "Edit") {
    const result = edit.safeParse(input);
    return result.success ? [{ path: result.data.file_path, lines: hunk(result.data) }] : [];
  }
  if (call.name === "MultiEdit") {
    const result = multi.safeParse(input);
    return result.success ? [{ path: result.data.file_path, lines: result.data.edits.flatMap(hunk) }] : [];
  }
  if (call.name !== "fileChange") return [];
  const result = changes.safeParse(input);
  if (!result.success) return [];
  return result.data.map(({ path, diff, kind }) => {
    const lines = split(diff);
    const start = lines.findIndex((line) => line.startsWith("@@"));
    const body =
      start >= 0
        ? lines.slice(start)
        : kind.type === "update"
          ? []
          : lines.map((line) => (kind.type === "delete" ? "-" : "+") + line);
    return { path: kind.move_path ?? path, lines: body };
  });
};

export const turnEdits = (work: readonly WorkEntry[]): DiffViewFile[] => {
  const byPath = new Map<string, string[]>();
  for (const entry of work) {
    if (entry.kind !== "tool" || entry.call.status !== "completed") continue;
    if (!["fileChange", "Edit", "MultiEdit"].includes(entry.call.name)) continue;
    for (const { path, lines } of previews(entry.call)) {
      if (!lines.length) continue;
      const previous = byPath.get(path);
      if (previous) previous.push("@@ Next edit @@", ...lines);
      else byPath.set(path, lines);
    }
  }
  return [...byPath].map(([path, lines]) => ({
    path,
    lines,
    status: "preview",
    additions: lines.filter((line) => line.startsWith("+")).length,
    deletions: lines.filter((line) => line.startsWith("-")).length,
  }));
};

export const turnPlan = (work: readonly WorkEntry[]) => {
  const last = work.findLast(
    (entry) => entry.kind === "tool" && entry.call.name === "TodoWrite" && entry.call.status === "completed",
  );
  if (last?.kind !== "tool") return [];
  const tasks = todos.safeParse(parsed(last.call.inputPreview)).data?.todos ?? [];
  const counts = new Map<string, number>();
  return tasks.map((task) => {
    const n = counts.get(task.content) ?? 0;
    counts.set(task.content, n + 1);
    return { ...task, key: n + "-" + task.content };
  });
};
