import { describe, expect, it } from "vitest";
import type { RabbitProfile } from "@matrix-os/contracts/rabbits";
import { editPatch } from "./edit-model";
import { FIGMA_RABBITS } from "./fixtures";
import { countLine, groupRabbits, needMeters, needsSummary, subLine, todayCost } from "./model";

const [theRabbit, pixel, medic] = FIGMA_RABBITS;

const profileOf = (summary = pixel!): RabbitProfile => ({
  ...summary, pronouns: null, purpose: "Keep the site fast", aspirations: [], traitChips: [],
  sliders: { careful_bold: 50, concise_thorough: 50, asks_does: 50, formal_casual: 50 }, autonomy: "ask_risky", actionOverrides: {}, pausedUntil: null,
});

describe("rabbits model", () => {
  it("never shows $0.00 for spend it doesn't know", () => {
    expect(todayCost({ kind: "unknown" })).toBeNull();
    expect(todayCost({ kind: "usd", microUsd: 1_200_000, day: "2026-12-09" })).toBe("$1.20");
    expect(todayCost({ kind: "paid_through", account: "Claude Max" })).toBe("Claude Max");
  });

  it("puts The rabbit first among yours and keeps org rabbits apart", () => {
    const groups = groupRabbits([...FIGMA_RABBITS].reverse());
    expect(groups.mine[0]?.name).toBe("The rabbit");
    expect(groups.org.map((rabbit) => rabbit.name)).toEqual(["Concierge", "Ledger"]);
    expect(countLine(groups)).toBe("5 rabbits · 2 org rabbits");
    expect(groupRabbits(FIGMA_RABBITS, "ci green").mine.map((rabbit) => rabbit.name)).toEqual(["Medic"]);
  });

  it("summarises needs by the lowest measured meter and skips meters with no data", () => {
    expect(needsSummary(medic!.needs)).toBe(20);
    expect(needMeters(theRabbit!.needs).map((meter) => meter.kind)).toEqual(["information", "permissions"]);
    expect(needsSummary(undefined)).toBeNull();
  });

  it("shortens the main computer in sub-lines", () => {
    expect(subLine(theRabbit!)).toBe("Your assistant · Main");
    expect(subLine(pixel!)).toBe("Frontend engineer · This Mac");
  });
});

describe("rabbit edit patch", () => {
  it("sends only what changed and clears with null", () => {
    const result = editPatch(profileOf(), { career: "Frontend engineer", pronouns: "they/them", purpose: "", role: "", email: "" });
    expect(result).toEqual({ ok: true, value: { pronouns: "they/them", purpose: null } });
  });

  it("makes an AI employee from a role and a work email", () => {
    const result = editPatch(profileOf(), { career: "Frontend engineer", pronouns: "", purpose: "Keep the site fast", role: "Web lead", email: "pixel@acme.com" });
    expect(result).toEqual({ ok: true, value: { role: "Web lead", workIdentity: { email: "pixel@acme.com" } } });
  });

  it("refuses a bad email before saving", () => {
    const result = editPatch(profileOf(), { career: "Frontend engineer", pronouns: "", purpose: "Keep the site fast", role: "", email: "not-an-email" });
    expect(result.ok).toBe(false);
  });

  it("lets The rabbit change pronouns only", () => {
    const result = editPatch(profileOf(theRabbit), { career: "Hacker", pronouns: "she/her", purpose: "x", role: "Boss", email: "a@b.co" });
    expect(result).toEqual({ ok: true, value: { pronouns: "she/her" } });
  });
});
