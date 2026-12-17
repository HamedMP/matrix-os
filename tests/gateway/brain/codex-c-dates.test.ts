import { describe, expect, it } from "vitest";
import { BrainEntitySchema } from "../../../packages/contracts/src/brain/entities.js";
import { extractImportantDates } from "../../../packages/gateway/src/brain/extract/dates.js";
import type { SourceDoc } from "../../../packages/gateway/src/brain/extract/types.js";

const mail = (itemId: string, date: string, snippet: string, direction: "received" | "sent" = "received"): SourceDoc => ({
  itemId, kind: "email", direction, from: { address: "a@example.com", name: null }, to: [], subject: "Hi", date: `${date}T08:00:00.000Z`, snippet,
});

describe("Codex P2-3: important dates prefer the newest evidence", () => {
  it("takes the date from the newest message and cites only evidence that agrees with it", () => {
    const [found] = extractImportantDates([
      mail("gmail:new", "2026-06-01", "Correction: Theo's birthday is on 3 March"),
      mail("gmail:old", "2026-01-10", "Theo's birthday is on 1 February"),
    ]);
    expect(found!.data).toMatchObject({ person: "Theo", kind: "birthday", month: 3, day: 3 });
    expect(found!.evidence.map((item) => item.itemId)).toEqual(["gmail:new"]);
  });

  it("keeps earlier evidence that agrees with the newest value", () => {
    const [found] = extractImportantDates([
      mail("gmail:1", "2026-01-10", "Theo's birthday is on 3 March"),
      mail("gmail:2", "2026-02-10", "Theo's birthday is on 1 February"),
      mail("gmail:3", "2026-06-01", "Theo's birthday is on 3 March"),
    ]);
    expect(found!.data).toMatchObject({ month: 3, day: 3 });
    expect(found!.evidence.map((item) => item.itemId)).toEqual(["gmail:1", "gmail:3"]);
  });

  it("records mail evidence as mail, not as a note", () => {
    const docs = [mail("gmail:r", "2026-01-10", "Theo's birthday is on 3 March"), mail("gmail:s", "2026-01-11", "Mia's birthday is on 2 May", "sent"),
      { ...mail("note:1", "2026-01-12", "Ana's birthday is on 4 June"), kind: "note" as const }];
    const kinds = Object.fromEntries(extractImportantDates(docs).map((entity) => [entity.data.person, entity.evidence[0]!.kind]));
    expect(kinds).toEqual({ Theo: "received_mail", Mia: "sent_mail", Ana: "note" });
    for (const entity of extractImportantDates(docs)) {
      BrainEntitySchema.parse({ id: "00000000-0000-4000-8000-000000000000", kind: entity.kind, status: "candidate", data: entity.data, evidence: entity.evidence, revision: 1 });
    }
  });
});
