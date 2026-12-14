import { getSchema } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { Node } from "@tiptap/pm/model";
import { expect, it } from "vite-plus/test";

import { documentExtensions, tidyMarkdown } from "./rich-extensions";

const manager = new MarkdownManager({ extensions: documentExtensions, indentation: { style: "space", size: 2 } });
const schema = getSchema(documentExtensions);
const roundTrip = (markdown: string) => tidyMarkdown(manager.serialize(manager.parse(markdown)));

const sample = `# Matrix OS

An AI operating system. Run **Matrix** on any *computer* you own, ~~not~~ just one.

## Quick start

\`matrix login\` then [read the docs](https://matrix-os.com "Docs").

- Files across every computer
- **Agents** that keep working
  - nested item

1. one
2. two

- [ ] write the spec
- [x] ship the files app

| Plan | Price |
| ---- | ----- |
| Free | $0    |
| Pro  | $20   |

\`\`\`ts
const answer = 42;
\`\`\`

> A quote

![Logo](./logo.png)

---

Last line.
`;

it("keeps every common markdown construct through the WYSIWYG model", () => {
  const doc = manager.parse(sample);
  expect(() => Node.fromJSON(schema, doc)).not.toThrow();
  expect(roundTrip(sample)).toBe(sample);
});

it("is stable: a second round trip changes nothing", () => {
  const once = roundTrip("Some _emphasis_ and a table:\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n");
  expect(roundTrip(once)).toBe(once);
  expect(manager.parse(once)).toEqual(
    manager.parse("Some _emphasis_ and a table:\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n"),
  );
});

it("keeps task states, nesting and code fences", () => {
  const tasks = "- [ ] open\n  - [x] nested done\n- [x] closed\n";
  expect(roundTrip(tasks)).toBe(tasks);
  const fence = "```\nplain\n```\n";
  expect(roundTrip(fence)).toBe(fence);
});
