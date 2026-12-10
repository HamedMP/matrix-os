// @vitest-environment jsdom
import React, { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { HatchDraftPayload, RabbitGraphRef, RabbitWorkHours } from "../../../packages/contracts/src/rabbits/index.js";
import { RabbitWorkHoursSchema } from "../../../packages/contracts/src/rabbits/index.js";
import { ReportsToField, WorkHoursField, formatReportsTo, formatWorkHours } from "../../../packages/ui/src/rabbits/work-schedule-fields.js";
import { chooseOption } from "./select-support.js";

// Parity layer (decision log 429, Figma M6.10): Hatch "Works" hours and "Reports to" on desktop too.
// User outcome: the owner picks when routines may run and who the rabbit reports to, sees it read back the way
// M6.10 shows it ("Weekdays 9:00–18:00", "Hamed"), and the values sent are valid for the real contract.

afterEach(() => { cleanup(); });
const tz = "Europe/Stockholm";

describe("formatWorkHours / formatReportsTo", () => {
  it("reads like M6.10", () => {
    expect(formatWorkHours(null)).toBe("Any time");
    expect(formatWorkHours({ days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00", tz })).toBe("Weekdays 9:00–18:00");
    expect(formatWorkHours({ days: [0, 1, 2, 3, 4, 5, 6], start: "08:00", end: "20:00", tz })).toBe("Every day 8:00–20:00");
    expect(formatWorkHours({ days: [1, 3], start: "09:30", end: "24:00", tz })).toBe("Mon, Wed 9:30–24:00");
    expect(formatReportsTo(null, [])).toBe("No one");
    expect(formatReportsTo({ kind: "person", ref: "Hamed" }, [])).toBe("Hamed");
    expect(formatReportsTo({ kind: "rabbit", ref: "bot_0123456789abcdef" }, [{ rabbitId: "bot_0123456789abcdef", name: "Pixel" }])).toBe("Pixel");
  });
});

function Harness({ start = null as RabbitWorkHours | null, reports = null as RabbitGraphRef | null, onChange }: {
  start?: RabbitWorkHours | null; reports?: RabbitGraphRef | null; onChange: (value: Partial<HatchDraftPayload>) => void;
}) {
  const [hours, setHours] = useState<RabbitWorkHours | null>(start);
  const [to, setTo] = useState<RabbitGraphRef | null>(reports);
  return <div>
    <WorkHoursField value={hours} timeZone={tz} onChange={(value) => { setHours(value); onChange({ workHours: value }); }} />
    <ReportsToField value={to} rabbits={[{ rabbitId: "bot_0123456789abcdef", name: "Pixel" }]} onChange={(value) => { setTo(value); onChange({ reportsTo: value }); }} />
  </div>;
}

describe("Hatch step 4 and review (M6.10 parity)", () => {
  it("saves Works and Reports to in the draft and shows both on the review the owner confirms", async () => {
    const { HatchFlow } = await import("../../../packages/ui/src/rabbits/hatch/HatchFlow.js");
    const { HatchDraftSchema } = await import("../../../packages/contracts/src/rabbits/index.js");
    const { hatchSettings } = await import("../../../packages/ui/src/rabbits/hatch-draft-edits.js");
    const at = new Date().toISOString();
    let draft = HatchDraftSchema.parse({ draftId: "hdr_0123456789abcdef", step: "purpose", source: "blank", payload: { purpose: "Keep CI green" },
      revision: 1, createdAt: at, updatedAt: at, expiresAt: at, hatchedRabbitId: null });
    const client = {
      list: async () => ({ rabbits: [], nextCursor: null, asOf: at }),
      drafts: {
        list: async () => [], get: async () => draft, discard: async () => undefined, create: async () => draft,
        update: async (_id: string, input: { baseRevision: number; payload?: HatchDraftPayload; step?: string }) => {
          draft = HatchDraftSchema.parse({ ...draft, revision: draft.revision + 1, step: input.step ?? draft.step, payload: { ...draft.payload, ...input.payload } });
          return draft;
        },
        hatch: async () => ({ rabbitId: "bot_0123456789abcdef", draftId: draft.draftId, operation: "created" as const }),
      },
    };
    render(<HatchFlow client={client as never} onHatched={() => undefined} onCancel={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: /Environment/ }));
    await chooseOption("Works", "Weekdays 9:00–18:00");
    await chooseOption("Reports to", "A person…");
    fireEvent.change(screen.getByLabelText("Person's name"), { target: { value: "Hamed" } });
    fireEvent.blur(screen.getByLabelText("Person's name"));
    fireEvent.click(screen.getByRole("button", { name: /Hatch$/ }));
    const review = await screen.findByRole("region", { name: "Ready to hatch" });
    expect(review.textContent).toContain("Weekdays 9:00–18:00");
    expect(review.textContent).toContain("Hamed");
    // What the owner confirms includes both, so a change in another window forces a fresh review.
    expect(hatchSettings({ workHours: { days: [1], start: "09:00", end: "10:00", tz } })).not.toEqual(hatchSettings({}));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(draft.payload.reportsTo).toEqual({ kind: "person", ref: "Hamed" });
    expect(draft.payload.workHours).toMatchObject({ days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" });
  });
});

describe("profile Work section (M6.10 parity)", () => {
  it("shows Works and Reports to and saves a change through the revision-checked PATCH", async () => {
    const { RabbitProfileView } = await import("../../../packages/ui/src/rabbits/RabbitProfileView.js");
    const { RabbitProfileSchema } = await import("../../../packages/contracts/src/rabbits/index.js");
    const { PROFILE_SAVE_DEBOUNCE_MS } = await import("../../../packages/ui/src/rabbits/use-rabbit-profile.js");
    const at = new Date().toISOString();
    const profile = RabbitProfileSchema.parse({
      rabbitId: "bot_0123456789abcdef", handle: "pixel", name: "Pixel", career: "Frontend engineer", isMatrixRabbit: false, scope: "personal",
      look: { colour: "sky", ears: "up", eyes: "pill", accessory: "headphones" }, status: { state: "idle", asOf: at },
      home: { computerId: null, label: "This computer", kind: "local" }, today: { kind: "unknown" }, revision: 3, createdAt: at, updatedAt: at,
      pronouns: null, purpose: null, aspirations: [], traitChips: [], autonomy: "act_report", actionOverrides: {}, pausedUntil: null,
      sliders: { careful_bold: 50, concise_thorough: 50, asks_does: 50, formal_casual: 50 },
      workHours: { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00", tz }, reportsTo: { kind: "person", ref: "Hamed" },
    });
    const patches: unknown[] = [];
    const client = {
      profile: async () => profile, list: async () => ({ rabbits: [], nextCursor: null, asOf: at }),
      lifeEvents: async () => [], skills: async () => [], needsYou: async () => [], memory: { list: async () => [] },
      update: async (_id: string, patch: Record<string, unknown>) => { patches.push(patch); return { ok: true, profile: { ...profile, ...patch, revision: 4 } }; },
    };
    render(<RabbitProfileView client={client as never} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    // Read-only first (R.2): the saved hours and manager as text, then Edit opens the pickers.
    const work = await screen.findByRole("region", { name: "Work" });
    expect(work.textContent).toContain("Weekdays 9:00–18:00");
    expect(work.textContent).toContain("Hamed");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect((await screen.findByRole("combobox", { name: "Works" })).textContent).toContain("Weekdays 9:00–18:00");
    expect(screen.getByRole("combobox", { name: "Reports to" }).textContent).toContain("A person…");
    expect((screen.getByLabelText("Person's name") as HTMLInputElement).value).toBe("Hamed");
    await chooseOption("Works", "Any time");
    await new Promise((resolve) => setTimeout(resolve, PROFILE_SAVE_DEBOUNCE_MS + 100));
    expect(patches.at(-1)).toMatchObject({ baseRevision: 3, workHours: null });
  });
});

describe("a refused manager at Hatch (gateway 400 invalid_request)", () => {
  it("points at Reports to, not at the purpose", async () => {
    const { HatchFlow } = await import("../../../packages/ui/src/rabbits/hatch/HatchFlow.js");
    const { HatchDraftSchema } = await import("../../../packages/contracts/src/rabbits/index.js");
    const { RabbitsClientError } = await import("../../../packages/ui/src/rabbits/rabbits-client.js");
    const at = new Date().toISOString();
    const draft = HatchDraftSchema.parse({ draftId: "hdr_0123456789abcdef", step: "hatch", source: "blank",
      payload: { purpose: "Keep CI green", reportsTo: { kind: "rabbit", ref: "bot_0123456789abcdef" } },
      revision: 1, createdAt: at, updatedAt: at, expiresAt: at, hatchedRabbitId: null });
    const client = {
      list: async () => ({ rabbits: [], nextCursor: null, asOf: at }),
      drafts: { list: async () => [draft], get: async () => draft, discard: async () => undefined, create: async () => draft,
        update: async () => draft, hatch: async () => { throw new RabbitsClientError("invalid_request"); } },
    };
    render(<HatchFlow client={client as never} onHatched={() => undefined} onCancel={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "Hatch" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Reports to");
    expect(alert.textContent).not.toContain("purpose");
  });
});

describe("Simple mode Advanced (live Figma R.12)", () => {
  it("lists the schedule and the policy in words", async () => {
    const { SimpleProfileView } = await import("../../../packages/ui/src/rabbits/SimpleProfileView.js");
    const { RabbitProfileSchema } = await import("../../../packages/contracts/src/rabbits/index.js");
    const at = new Date().toISOString();
    const profile = RabbitProfileSchema.parse({
      rabbitId: "bot_0123456789abcdef", handle: "ledger", name: "Ledger", career: "Invoice matcher", isMatrixRabbit: false, scope: "personal",
      look: { colour: "leaf", ears: "up", eyes: "pill", accessory: "beanie" }, status: { state: "working", asOf: at },
      home: { computerId: "acme-ops", label: "acme-ops", kind: "matrix" }, today: { kind: "unknown" }, revision: 3, createdAt: at, updatedAt: at,
      pronouns: null, purpose: "Match invoices", aspirations: [], traitChips: [], autonomy: "act_report", actionOverrides: {}, pausedUntil: null,
      sliders: { careful_bold: 30, concise_thorough: 50, asks_does: 40, formal_casual: 50 },
      workHours: { days: [1, 2, 3, 4, 5], start: "08:00", end: "18:00", tz },
    });
    render(<SimpleProfileView profile={profile} edit={() => undefined} />);
    const details = screen.getByText("Advanced").closest("details")!;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    expect((await screen.findByText("Schedule")).nextElementSibling?.textContent).toBe("Weekdays 8:00–18:00");
    expect(screen.getByText("Policy").nextElementSibling?.textContent).toBe("Act and report");
  });
});

describe("WorkHoursField and ReportsToField", () => {
  it("sends contract-valid weekday hours in the owner's time zone, and clears to Any time", async () => {
    const sent: Array<Partial<HatchDraftPayload>> = [];
    render(<Harness onChange={(value) => sent.push(value)} />);
    await chooseOption("Works", "Weekdays 9:00–18:00");
    const hours = sent.at(-1)!.workHours!;
    expect(hours).toEqual({ days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00", tz });
    expect(RabbitWorkHoursSchema.safeParse(hours).success).toBe(true);
    await chooseOption("Works", "Any time");
    expect(sent.at(-1)).toEqual({ workHours: null });
  });

  it("edits custom days and times without sending an invalid span", async () => {
    const sent: Array<Partial<HatchDraftPayload>> = [];
    render(<Harness start={{ days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00", tz }} onChange={(value) => sent.push(value)} />);
    await chooseOption("Works", "Custom");
    fireEvent.click(screen.getByRole("checkbox", { name: "Sat" }));
    expect(sent.at(-1)!.workHours!.days).toEqual([1, 2, 3, 4, 5, 6]);
    fireEvent.change(screen.getByLabelText("Works until"), { target: { value: "08:00" } });
    // End before start is not sent; the field says why.
    expect(sent.at(-1)!.workHours!.end).toBe("18:00");
    expect(screen.getByRole("alert").textContent).toContain("after");
  });

  it("reports to a person by name or to one of the owner's rabbits", async () => {
    const sent: Array<Partial<HatchDraftPayload>> = [];
    render(<Harness onChange={(value) => sent.push(value)} />);
    await chooseOption("Reports to", "Pixel");
    expect(sent.at(-1)).toEqual({ reportsTo: { kind: "rabbit", ref: "bot_0123456789abcdef" } });
    await chooseOption("Reports to", "A person…");
    fireEvent.change(screen.getByLabelText("Person's name"), { target: { value: " Hamed " } });
    fireEvent.blur(screen.getByLabelText("Person's name"));
    expect(sent.at(-1)).toEqual({ reportsTo: { kind: "person", ref: "Hamed" } });
    await chooseOption("Reports to", "No one");
    expect(sent.at(-1)).toEqual({ reportsTo: null });
  });
});
