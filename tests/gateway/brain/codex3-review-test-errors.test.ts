import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { findSwallowedErrors } from "../../../scripts/review/swallowed-errors.mjs";

it.each(["codex2-c-builtin-grant.test.ts", "codex2-d-looks-right-notes.test.ts"])(
  "surfaces unexpected errors in %s",
  async (name) => {
    const source = await readFile(new URL(name, import.meta.url), "utf8");
    expect(findSwallowedErrors(source)).toEqual([]);
  },
);
