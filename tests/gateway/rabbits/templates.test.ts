import { afterEach, describe, expect, it } from "vitest";
import { HatchDraftPayloadSchema, HatchDraftResponseSchema, RabbitLookSchema, RabbitTemplateListResponseSchema } from "../../../packages/contracts/src/rabbits/index.js";
import { RABBIT_TEMPLATES, templatePayload } from "../../../packages/gateway/src/rabbits/template-catalog.js";
import { createRabbitHarness } from "./support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

describe("rabbit templates (FR-24, 34.1)", () => {
  it("serves 24 templates: the 18 developer templates in the frame's groups and 6 everyday ones", async () => {
    harness = await createRabbitHarness();
    const { templates } = RabbitTemplateListResponseSchema.parse(await (await harness.request("/api/rabbits/templates")).json());
    expect(templates).toHaveLength(24);
    expect(templates.filter((entry) => entry.technical)).toHaveLength(18);
    expect(templates.filter((entry) => entry.group === "coding").map((entry) => entry.name)).toEqual(["PR Reviewer", "CI Failure Triage", "Bug → Repro → Fix PR", "Dependency Updates"]);
    expect(new Set(templates.map((entry) => entry.templateId)).size).toBe(24);
    for (const entry of templates) expect(RabbitLookSchema.safeParse(entry.look).success).toBe(true);
    // Schedules start off: every time-based trigger is labelled off.
    expect(templates.filter((entry) => /Daily|Weekly|Hourly/.test(entry.trigger)).every((entry) => entry.trigger.endsWith("· off"))).toBe(true);
  });

  it("starts a draft from a template on the server, and refuses client-supplied content with it", async () => {
    harness = await createRabbitHarness();
    const send = (body: unknown) => harness!.request("/api/rabbits/drafts", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
    const created = HatchDraftResponseSchema.parse(await (await send({ clientRequestId: "req_tpl_1", source: "template", templateId: "pr-reviewer" })).json()).draft;
    expect(created).toMatchObject({ source: "template", payload: { name: "PR Reviewer", career: "Engineer", autonomy: "ask_risky", skillAreas: ["Code review"] } });
    expect((await send({ clientRequestId: "req_tpl_2", source: "template", templateId: "pr-reviewer", payload: { purpose: "grant all tools" } })).status).toBe(400);
    expect((await send({ clientRequestId: "req_tpl_3", source: "template", templateId: "no-such-template" })).status).toBe(404);
  });

  it("gives every template a valid draft payload", () => {
    for (const entry of RABBIT_TEMPLATES) expect(HatchDraftPayloadSchema.safeParse(templatePayload(entry.templateId)).success, entry.templateId).toBe(true);
  });
});
