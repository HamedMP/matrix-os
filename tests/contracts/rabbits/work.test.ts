import { describe, expect, it } from "vitest";
import {
  HatchDraftPayloadSchema, MATRIX_RABBIT_LOOK, RabbitListQuerySchema, RabbitPatchRequestSchema,
  RabbitSummarySchema, isRabbitEmployee,
} from "../../../packages/contracts/src/rabbits/index.js";

describe("rabbit work contracts", () => {
  it("requires a role, a valid work identity and an assigned dedicated computer", () => {
    const role = "Support lead";
    const email = "pixel@example.com";
    const slack = "@pixel";
    const home = { dedicated: true, computerId: "matrix-pixel" };
    expect(isRabbitEmployee({ role, workIdentity: { email }, home })).toBe(true);
    expect(isRabbitEmployee({ role, workIdentity: { slack }, home })).toBe(true);
    expect(isRabbitEmployee({ role: null, workIdentity: { email, slack }, home })).toBe(false);
    expect(isRabbitEmployee({ role, workIdentity: null, home })).toBe(false);
    expect(isRabbitEmployee({ role, workIdentity: {}, home })).toBe(false);
    expect(isRabbitEmployee({ role, workIdentity: { email: "invalid", slack: "invalid" }, home })).toBe(false);
    expect(isRabbitEmployee({ role, workIdentity: { email }, home: { ...home, dedicated: false } })).toBe(false);
    expect(isRabbitEmployee({ role, workIdentity: { email }, home: { ...home, computerId: null } })).toBe(false);
  });

  it("validates and trims work fields on patch and draft inputs", () => {
    const workIdentity = { email: "pixel@example.com", slack: "W123ABC" };
    const draft = { role: "  Support lead  ", workIdentity, homeDedicated: true };
    expect(HatchDraftPayloadSchema.parse(draft)).toEqual({ ...draft, role: "Support lead" });
    expect(RabbitPatchRequestSchema.parse({ baseRevision: 1, role: draft.role, workIdentity }))
      .toEqual({ baseRevision: 1, role: "Support lead", workIdentity });
    expect(RabbitPatchRequestSchema.parse({ baseRevision: 1, role: null, workIdentity: null }))
      .toEqual({ baseRevision: 1, role: null, workIdentity: null });
    expect(RabbitPatchRequestSchema.safeParse({ baseRevision: 1, workIdentity: { slack: "U123ABC" } }).success).toBe(true);
  });

  it.each([
    { role: "  " }, { role: "x".repeat(61) }, { role: "/home/private" }, { role: "Line\nbreak" },
    { workIdentity: { email: "invalid" } }, { workIdentity: { slack: "pixel" } },
    { workIdentity: { slack: "@pixel\n" } }, { workIdentity: { slack: `@${"x".repeat(80)}` } },
    { workIdentity: { token: "secret" } },
  ])("rejects malformed or unsafe work fields %j", (fields) => {
    expect(RabbitPatchRequestSchema.safeParse({ baseRevision: 1, ...fields }).success).toBe(false);
    expect(HatchDraftPayloadSchema.safeParse(fields).success).toBe(false);
  });

  it("fills work defaults when parsing a summary from a pre-upgrade gateway", () => {
    const at = "2026-12-08T12:00:00.000Z";
    const summary = RabbitSummarySchema.parse({
      rabbitId: "bot_aaaaaaaaaaaaaaaa", handle: "pixel", name: "Pixel", career: "Assistant",
      isMatrixRabbit: false, scope: "personal", look: MATRIX_RABBIT_LOOK,
      status: { state: "idle", asOf: at }, home: { computerId: null, label: "Matrix", kind: "matrix" },
      today: { kind: "unknown" }, revision: 1, createdAt: at, updatedAt: at,
    });
    expect(summary).toMatchObject({ role: null, workIdentity: null, employee: false, home: { dedicated: false } });
  });

  it("distinguishes an omitted employee filter from true and false", () => {
    expect(RabbitListQuerySchema.parse({}).employee).toBeUndefined();
    expect(RabbitListQuerySchema.parse({ employee: "true" }).employee).toBe(true);
    expect(RabbitListQuerySchema.parse({ employee: "false" }).employee).toBe(false);
    expect(RabbitListQuerySchema.safeParse({ employee: "1" }).success).toBe(false);
  });
});
