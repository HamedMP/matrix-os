// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HatchDraftSchema, RabbitTemplateSummarySchema, type HatchDraftPayload } from "../../../packages/contracts/src/rabbits/index.js";
import { RabbitsHome } from "../../../packages/ui/src/rabbits/RabbitsHome.js";
import type { RabbitsClient } from "../../../packages/ui/src/rabbits/rabbits-client.js";

afterEach(cleanup);
const at = new Date().toISOString();
const prReviewer = RabbitTemplateSummarySchema.parse({ templateId: "pr-reviewer", version: 1, group: "coding", name: "PR Reviewer",
  description: "Reviews every PR, posts findings", trigger: "GitHub PR opened", icon: "git-pull-request", career: "Engineer",
  look: { colour: "sky", ears: "up", eyes: "pill", accessory: "headphones" }, technical: true });

function fakeClient() {
  const create = vi.fn(async (input: { templateId?: string }) => HatchDraftSchema.parse({ draftId: "hdr_0123456789abcdef", step: "purpose",
    source: input.templateId ? "template" : "blank", revision: 1, createdAt: at, updatedAt: at, expiresAt: at, hatchedRabbitId: null,
    payload: (input.templateId ? { name: "PR Reviewer", purpose: "Review every new pull request.", career: "Engineer" } : {}) satisfies HatchDraftPayload }));
  return {
    list: vi.fn(async () => ({ rabbits: [], nextCursor: null, asOf: at })),
    templates: vi.fn(async () => [prReviewer]),
    warrens: { list: vi.fn(async () => []) },
    drafts: { create, update: vi.fn(), hatch: vi.fn(), list: vi.fn(async () => []), discard: vi.fn() },
  } as unknown as RabbitsClient & { drafts: { create: typeof create } };
}

describe("New rabbit from a template (34.1 → R.3)", () => {
  it("opens the template gallery, then Hatch prefilled by the server", async () => {
    const client = fakeClient();
    render(<RabbitsHome computers={[{ id: "main", label: "Main", client }]} initialView="hatch" />);
    expect(await screen.findByText("Start from a template; schedules start off")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "All 1" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "PR Reviewer: Reviews every PR, posts findings" }));
    const purpose = await screen.findByLabelText("What is your rabbit for?");
    await vi.waitFor(() => expect((purpose as HTMLTextAreaElement).value).toBe("Review every new pull request."));
    expect(client.drafts.create).toHaveBeenCalledWith(expect.objectContaining({ source: "template", templateId: "pr-reviewer" }));
    expect(screen.getByLabelText("Preview").textContent).toContain("PR Reviewer");
  });

  it("resumes an unfinished draft of the same template instead of making another (Codex P1)", async () => {
    const client = fakeClient();
    const saved = HatchDraftSchema.parse({ draftId: "hdr_fedcba9876543210", step: "personality", source: "template", templateId: "pr-reviewer", revision: 3,
      createdAt: at, updatedAt: at, expiresAt: at, hatchedRabbitId: null, payload: { name: "PR Reviewer", purpose: "My edited purpose" } });
    (client.drafts as unknown as { list: ReturnType<typeof vi.fn> }).list = vi.fn(async (_signal?: AbortSignal, query?: { templateId?: string }) =>
      query?.templateId === "pr-reviewer" ? [saved] : []);
    render(<RabbitsHome computers={[{ id: "main", label: "Main", client }]} initialView="hatch" />);
    fireEvent.click(await screen.findByRole("button", { name: "PR Reviewer: Reviews every PR, posts findings" }));
    expect(await screen.findByText(/Picked up your unfinished rabbit/)).toBeTruthy();
    expect(client.drafts.create).not.toHaveBeenCalled();
  });

  it("starts from scratch with an empty draft", async () => {
    const client = fakeClient();
    render(<RabbitsHome computers={[{ id: "main", label: "Main", client }]} initialView="hatch" />);
    fireEvent.click(await screen.findByRole("button", { name: "Start from scratch" }));
    const purpose = await screen.findByLabelText("What is your rabbit for?");
    expect((purpose as HTMLTextAreaElement).value).toBe("");
    expect(client.drafts.create).toHaveBeenCalledWith(expect.objectContaining({ source: "blank" }));
  });
});
