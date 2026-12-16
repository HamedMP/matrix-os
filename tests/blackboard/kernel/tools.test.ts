// Spec 2797 → Kernel tools (T056). Faults caught: a tool that acts on input
// it never validated, a missing gateway dependency that only fails on the
// model's first call, and a patch tool that writes through to the stored view
// before `views_commit`.
import { describe, expect, it, vi } from "vitest";
import {
  BLACKBOARD_TOOL_NAMES,
  BlackboardToolDepsError,
  blackboardToolDefinitions,
  type BlackboardToolDeps,
} from "../../../packages/kernel/src/tools/blackboard.js";
import { RADIAL_CLOCK_SOURCE, radialClockManifest } from "../fixtures/owner-block.js";

const TURN = "turn_01JF9M4TABCDEF";
const OWNER = "user_a";
const VIEW = "view_01JF9M4T";

function deps(overrides: Partial<BlackboardToolDeps> = {}) {
  const stored = { revision: 1, ops: [] as unknown[] };
  const draft: unknown[] = [];
  const value: BlackboardToolDeps = {
    turnId: TURN,
    ownerId: OWNER,
    turns: { isLive: vi.fn(() => true) },
    views: { catalog: vi.fn(async () => ({ blocks: [] })), get: vi.fn(async () => ({ view: {} })), sources: vi.fn(async () => ({ operations: [] })) },
    drafts: {
      patch: vi.fn(async (_view, ops) => {
        draft.push(...ops);
        return { ok: true, issues: [] };
      }),
      commit: vi.fn(async () => {
        stored.ops.push(...draft);
        stored.revision += 1;
        return { ok: true, revision: stored.revision };
      }),
      patchSpace: vi.fn(async () => ({ ok: true })),
    },
    ask: { ask: vi.fn(async () => ({ answered: true as const, answer: "EUR" })) },
    blocks: { create: vi.fn(async () => ({ ok: false, code: "blocks_unavailable" })) },
    ...overrides,
  };
  return { value, stored };
}

function byName(value: BlackboardToolDeps) {
  return Object.fromEntries(blackboardToolDefinitions(value).map((definition) => [definition.name, definition]));
}

const VALID: Record<(typeof BLACKBOARD_TOOL_NAMES)[number], unknown> = {
  views_catalog: { query: ["stat"] },
  views_get: { viewId: VIEW, nodeIds: ["n_total"] },
  views_sources: {},
  views_ask: { question: "Which currency?", options: ["EUR", "USD"] },
  views_patch: { viewId: VIEW, ops: [{ op: "replace", path: "/name", value: "Money" }], note: "Rename" },
  views_commit: { viewId: VIEW, summary: "Renamed the view" },
  blocks_create: { manifest: radialClockManifest(), source: RADIAL_CLOCK_SOURCE },
  space_patch: { patch: { theme: { preset: "paper" } }, note: "Paper theme" },
};

const INVALID: Record<(typeof BLACKBOARD_TOOL_NAMES)[number], unknown> = {
  views_catalog: { query: ["<script>"] },
  views_get: { viewId: "../etc/passwd" },
  views_sources: { op: "db.find" },
  views_ask: { question: "Pick one", options: ["only one"] },
  views_patch: { viewId: VIEW, ops: [{ op: "move", from: "/a", path: "/b" }], note: "x" },
  views_commit: { viewId: VIEW, summary: "" },
  blocks_create: { manifest: { type: "owner.chart" } },
  space_patch: { patch: { theme: { preset: "neon" } }, note: "x" },
};

const PORT: Record<(typeof BLACKBOARD_TOOL_NAMES)[number], (value: BlackboardToolDeps) => unknown> = {
  views_catalog: (value) => value.views.catalog,
  views_get: (value) => value.views.get,
  views_sources: (value) => value.views.sources,
  views_ask: (value) => value.ask.ask,
  views_patch: (value) => value.drafts.patch,
  views_commit: (value) => value.drafts.commit,
  blocks_create: (value) => value.blocks.create,
  space_patch: (value) => value.drafts.patchSpace,
};

describe("blackboard kernel tools", () => {
  it("defines exactly the eight tools of the spec", () => {
    expect(blackboardToolDefinitions(deps().value).map((definition) => definition.name)).toEqual([
      "views_catalog", "views_get", "views_sources", "views_ask", "views_patch", "views_commit", "blocks_create", "space_patch",
    ]);
  });

  for (const name of BLACKBOARD_TOOL_NAMES) {
    it(`${name} refuses invalid input without reaching the gateway`, async () => {
      const { value } = deps();
      const result = await byName(value)[name]!.handler(INVALID[name]);
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toMatch(/^Invalid input/);
      expect(PORT[name](value)).not.toHaveBeenCalled();
    });

    it(`${name} passes valid input to its port and returns data`, async () => {
      const { value } = deps();
      const tools = byName(value);
      // A block is made only after the catalog was read (rung 3 only when no block fits).
      if (name === "blocks_create") await tools.views_catalog!.handler({});
      const result = await tools[name]!.handler(VALID[name]);
      expect(result.isError).toBeUndefined();
      expect(PORT[name](value)).toHaveBeenCalledTimes(1);
      expect(() => JSON.parse(result.content[0]!.text)).not.toThrow();
    });
  }

  it("refuses a patch too large to stream as one small step", async () => {
    const { value } = deps();
    const ops = Array.from({ length: 30 }, (_, index) => ({ op: "add", path: `/state/k${index}`, value: "x".repeat(1_000) }));
    const result = await byName(value).views_patch!.handler({ viewId: VIEW, ops, note: "Bulk" });
    expect(result.isError).toBe(true);
    expect(value.drafts.patch).not.toHaveBeenCalled();
  });

  it("keeps a port's internal error out of the model's view", async () => {
    const failing = deps({ views: { catalog: vi.fn(async () => { throw new Error("postgres://secret@db failed"); }), get: vi.fn(), sources: vi.fn() } });
    const result = await byName(failing.value).views_catalog!.handler({});
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).not.toContain("postgres");
  });

  describe("registration", () => {
    const required = [
      ["turns", "isLive"], ["views", "catalog"], ["views", "get"], ["views", "sources"],
      ["drafts", "patch"], ["drafts", "commit"], ["drafts", "patchSpace"], ["ask", "ask"], ["blocks", "create"],
    ] as const;

    for (const [port, method] of required) {
      it(`fails at registration when ${port}.${method} is missing`, () => {
        const { value } = deps();
        const broken = { ...value, [port]: { ...(value[port] as object), [method]: undefined } } as BlackboardToolDeps;
        expect(() => blackboardToolDefinitions(broken)).toThrow(BlackboardToolDepsError);
      });
    }

    it("fails at registration without a valid turn id or owner", () => {
      expect(() => blackboardToolDefinitions({ ...deps().value, turnId: "chat_123" })).toThrow(BlackboardToolDepsError);
      expect(() => blackboardToolDefinitions({ ...deps().value, ownerId: "" })).toThrow(BlackboardToolDepsError);
    });
  });

  it("never persists a draft before views_commit", async () => {
    const { value, stored } = deps();
    const tools = byName(value);
    await tools.views_patch!.handler(VALID.views_patch);
    await tools.views_patch!.handler({ viewId: VIEW, ops: [{ op: "add", path: "/state/month", value: "2026-12" }], note: "Month" });
    await tools.space_patch!.handler(VALID.space_patch);
    expect(stored).toEqual({ revision: 1, ops: [] });
    expect(value.drafts.commit).not.toHaveBeenCalled();
    await tools.views_commit!.handler(VALID.views_commit);
    expect(stored.revision).toBe(2);
    expect(stored.ops).toHaveLength(2);
  });
});
