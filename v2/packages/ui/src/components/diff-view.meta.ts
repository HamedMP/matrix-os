import type { ComponentMeta } from "../meta";

export const diffViewMeta = {
  component: "DiffView",
  whenNotToUse: [
    {
      when: "Showing a file's current text",
      why: "The diff view only shows changed lines with their markers.",
      instead: "the Files text viewer",
    },
    {
      when: "A one-line summary of what changed",
      why: "The diff view lists every changed line.",
      instead: "a work-log row with +N −M",
    },
  ],
  aliases: ["patch view", "working tree diff"],
  allowedClasses: [],
  allowedStyles: [],
  example:
    '<DiffView files={[{ path: "src/app.ts", status: "modified", additions: 3, deletions: 1, lines: ["@@ -1,3 +1,5 @@", "+import x"] }]} truncated={false} />',
} satisfies ComponentMeta;
