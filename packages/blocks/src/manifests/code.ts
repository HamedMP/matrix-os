/** Code and system blocks (stack F3): manifests only. Server-safe (no React), loaded by the gateway and the kernel. */
import { z } from "zod/v4";
import { blockManifest } from "#blocks/manifest";
import { FormatSchema } from "#blocks/format";
import { MAX_ROWS, ROWS, RowSelect } from "#blocks/manifests/data";

const Copy = z.string().max(40);

export const terminalManifest = blockManifest({
  type: "terminal",
  version: 1,
  category: "code",
  summary: "The last lines of a terminal's output as plain text, read-only.",
  props: z.object({ title: Copy.default(""), lines: z.int().min(2).max(200).default(40) }),
  binds: { output: { kind: "any" } },
  events: { open: z.object({}) },
  size: { minSpan: 4, idealSpan: 6, minHeight: 3 },
  use: ["watching a build, test run or agent's terminal"],
  avoid: ["a file's contents: use code"],
  examples: [{ prompt: "Watch my test run", node: { id: "n_tests", type: "terminal", props: { title: "recipe-box" }, bind: { output: "terminalOutput" }, actions: { open: { op: "view.open", input: { target: "terminal" } } } } }],
  empty: "No output yet",
  a11y: { role: "log", label: "Terminal output" },
  copy: ["title"],
});

export const codeManifest = blockManifest({
  type: "code",
  version: 1,
  category: "code",
  summary: "A file's source with line numbers, in a fixed-width font.",
  props: z.object({ start: z.int().min(1).max(1_000_000).default(1) }),
  binds: { code: { kind: "string" }, path: { kind: "string" } },
  events: {},
  size: { minSpan: 4, idealSpan: 6, minHeight: 3 },
  use: ["showing a short file or snippet"],
  avoid: ["changes to a file: use diff"],
  examples: [{ prompt: "Show the parser file", node: { id: "n_parser", type: "code", bind: { code: "file.text", path: "file.path" } } }],
  empty: "No code yet",
  a11y: { role: "figure", label: "Code" },
  isEmpty: (data) => typeof data.code !== "string" || data.code === "",
});

export const diffManifest = blockManifest({
  type: "diff",
  version: 1,
  category: "code",
  summary: "One file's unified diff with added and removed lines marked and counted.",
  props: z.object({}),
  binds: { diff: { kind: "string" }, path: { kind: "string" } },
  events: {},
  size: { minSpan: 4, idealSpan: 6, minHeight: 3 },
  use: ["what an agent changed in a file"],
  avoid: ["a whole file: use code"],
  examples: [{ prompt: "What changed in the import page", node: { id: "n_change", type: "diff", bind: { diff: "change.patch", path: "change.path" } } }],
  empty: "No changes",
  a11y: { role: "figure", label: "Diff" },
  isEmpty: (data) => typeof data.diff !== "string" || data.diff.trim() === "",
});

export const filesTreeManifest = blockManifest({
  type: "files.tree",
  version: 1,
  category: "code",
  summary: "A folder tree that expands and collapses; opening a file reports its path.",
  props: z.object({ label: Copy.default("Files") }),
  binds: { tree: { kind: "tree" } },
  events: { open: z.object({ path: z.string().max(1024) }) },
  size: { minSpan: 3, idealSpan: 4, minHeight: 4 },
  use: ["a project's files"],
  avoid: ["a flat list of recent files: use list"],
  examples: [{ prompt: "The files in recipe box", node: { id: "n_files", type: "files.tree", bind: { tree: "projectFiles" }, actions: { open: { op: "view.open", input: { file: "{{ path }}" } } } } }],
  empty: "No files yet",
  a11y: { role: "tree", label: "Files" },
  copy: ["label"],
});

export const worktreeListManifest = blockManifest({
  type: "worktree.list",
  version: 1,
  category: "code",
  summary: "Branches being worked on, with who is on them, their line counts and a review button.",
  props: z.object({ max: z.int().min(1).max(MAX_ROWS).default(20), label: z.string().max(60).default("") }),
  binds: { rows: ROWS },
  events: { review: RowSelect },
  size: { minSpan: 4, idealSpan: 6, minHeight: 3 },
  use: ["a project's open worktrees and what is ready to review"],
  avoid: ["files in one worktree: use files.tree"],
  examples: [{ prompt: "Branches ready for review", node: { id: "n_branches", type: "worktree.list", bind: { rows: "worktrees" }, actions: { review: { op: "view.open", input: { worktree: "{{ row.name }}" } } } } }],
  empty: "No worktrees yet",
  a11y: { role: "list", label: "Worktrees" },
  copy: ["label"],
});

export const previewManifest = blockManifest({
  type: "preview",
  version: 1,
  category: "code",
  summary: "A framed preview of a page or view with its address and whether it is published.",
  props: z.object({ label: Copy.default("Preview") }),
  binds: { page: { kind: "any" } },
  events: {},
  children: { min: 0, max: 1 },
  size: { minSpan: 4, idealSpan: 6, minHeight: 4 },
  use: ["what a published page looks like", "a view being built"],
  avoid: ["a live app: use app.live"],
  examples: [{ prompt: "Preview my money page", node: { id: "n_page", type: "preview", bind: { page: "site" }, children: [{ id: "n_page_total", type: "stat", props: { label: "Spent in December", format: "currency:EUR" }, bind: { value: "spend | sum:amount" } }] } }],
  empty: "Nothing to preview yet",
  a11y: { role: "region", label: "Preview" },
  copy: ["label"],
});

export const integrationCardManifest = blockManifest({
  type: "integration.card",
  version: 1,
  category: "system",
  summary: "One integration with what it can do and whether it is connected, or a Connect button.",
  props: z.object({}),
  binds: { integration: { kind: "any" } },
  events: { connect: z.object({ id: z.string().max(80) }) },
  size: { minSpan: 3, idealSpan: 4, minHeight: 1 },
  use: ["a service the owner can connect, such as a calendar or mail"],
  avoid: ["many integrations at once: use list"],
  examples: [{ prompt: "Let me connect Gmail", node: { id: "n_gmail", type: "integration.card", bind: { integration: "integrations | filter:id=gmail | first" }, actions: { connect: { op: "integrations.connect", input: { id: "{{ id }}" } } } } }],
  empty: "No integration",
  a11y: { role: "article", label: "Integration" },
});

export const usageMeterManifest = blockManifest({
  type: "usage.meter",
  version: 1,
  category: "system",
  summary: "How much of a limit is used, split by what used it.",
  props: z.object({ label: Copy.default(""), format: FormatSchema.optional() }),
  binds: { used: { kind: "number" }, limit: { kind: "number" }, parts: ROWS },
  events: {},
  size: { minSpan: 3, idealSpan: 4, minHeight: 2 },
  use: ["AI credit, storage or seats against a limit"],
  avoid: ["several unrelated goals: use progress"],
  examples: [{ prompt: "My AI credit this month", node: { id: "n_credit", type: "usage.meter", props: { label: "AI credit this month", format: "currency:EUR" }, bind: { used: "usage | sum:cost", limit: "plan.credit", parts: "usageByKind" } } }],
  empty: "No usage yet",
  a11y: { role: "meter", label: "Usage" },
  copy: ["label"],
  isEmpty: (data) => typeof data.used !== "number",
});
