/// <reference types="node" />
import { readFileSync } from "node:fs";
import { expect, it } from "vite-plus/test";
import type { z } from "zod";

import { LayoutV1, LayoutWrite } from "./layout.ts";
import { AttachTerminal, CoreStatus, DisplayFacts, StartTerminal, TerminalEnd } from "./terminal.ts";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../../../crates/matrix-core/fixtures/${name}.json`, import.meta.url), "utf8"));

const schemas: Record<string, z.ZodType> = {
  AttachTerminal,
  CoreStatus,
  DisplayFacts,
  LayoutV1,
  StartTerminal,
  TerminalEnd,
};

it.each(Object.entries(schemas))("%s round-trips the matrix-core fixture unchanged", (name, schema) => {
  const value = fixture(name);
  expect(JSON.parse(JSON.stringify(schema.parse(value)))).toEqual(value);
});

it("rejects what matrix-core rejects", () => {
  const start = { ...(fixture("StartTerminal") as object) };
  expect(
    StartTerminal.safeParse({ ...start, display: { ...DisplayFacts.parse(fixture("DisplayFacts")), bg: "#zzzzzz" } })
      .success,
  ).toBe(false);
  expect(StartTerminal.safeParse({ ...start, cols: 1001 }).success).toBe(false);
  expect(StartTerminal.safeParse({ ...start, extra: true }).success).toBe(false);
  expect(StartTerminal.safeParse({ ...start, computerId: "cmp_Upper" }).success).toBe(false);
  const attach = fixture("AttachTerminal") as object;
  expect(AttachTerminal.safeParse({ ...attach, history: 10_001 }).success).toBe(false);
  expect(AttachTerminal.safeParse({ ...attach, rows: 0 }).success).toBe(false);
  expect(DisplayFacts.safeParse({ ...DisplayFacts.parse(fixture("DisplayFacts")), cell: [513, 18] }).success).toBe(
    false,
  );
  expect(TerminalEnd.safeParse({ reason: "killed", exitCode: null }).success).toBe(false);
});

it("layout writes carry the base revision and reject unknown places", () => {
  const layout = LayoutV1.parse(fixture("LayoutV1"));
  expect(LayoutWrite.parse({ layout, baseRevision: 0 }).layout.places).toHaveLength(4);
  expect(LayoutV1.safeParse({ ...layout, places: [{ kind: "terminal" }] }).success).toBe(false);
  expect(LayoutV1.safeParse({ ...layout, places: [{ kind: "settings", extra: 1 }] }).success).toBe(false);
});
