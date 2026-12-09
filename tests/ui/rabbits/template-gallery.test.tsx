// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HatchDraftSchema, RabbitTemplateSummarySchema, type HatchDraftPayload } from "../../../packages/contracts/src/rabbits/index.js";
import { RabbitsHome } from "../../../packages/ui/src/rabbits/RabbitsHome.js";
import { RabbitsClientError, type RabbitsClient } from "../../../packages/ui/src/rabbits/rabbits-client.js";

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

function openTemplates(client: RabbitsClient) {
  render(<RabbitsHome computers={[{ id: "main", label: "Main", client }]} />);
  fireEvent.click(screen.getByRole("button", { name: "Templates", exact: true }));
}

describe("template gallery looks like live Figma 34.1", () => {
  it("titles the view New rabbit and draws each template's own line icon", async () => {
    const client = fakeClient();
    openTemplates(client);
    expect(await screen.findByRole("heading", { name: "New rabbit" })).toBeTruthy();
    const card = await screen.findByRole("button", { name: "PR Reviewer: Reviews every PR, posts findings" });
    expect(card.querySelector('[data-template-icon="git-pull-request"]')).toBeTruthy();
  });
});

describe("New rabbit from a template (34.1 → R.3)", () => {
  it("opens the template gallery, then Hatch prefilled by the server", async () => {
    const client = fakeClient();
    openTemplates(client);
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
    openTemplates(client);
    fireEvent.click(await screen.findByRole("button", { name: "PR Reviewer: Reviews every PR, posts findings" }));
    expect(await screen.findByText(/Picked up your unfinished rabbit/)).toBeTruthy();
    expect(client.drafts.create).not.toHaveBeenCalled();
  });

  const discoveryDraft = HatchDraftSchema.parse({ draftId: "hdr_fedcba9876543210", step: "purpose", source: "discovery", revision: 3,
    createdAt: at, updatedAt: at, expiresAt: at, hatchedRabbitId: null, payload: { name: "Scout", purpose: "Find new projects" } });

  it("starts from scratch with an empty draft when another workflow has an unfinished draft", async () => {
    const client = fakeClient();
    vi.mocked(client.drafts.list).mockResolvedValue([discoveryDraft]);
    openTemplates(client);
    fireEvent.click(await screen.findByRole("button", { name: "Start from scratch" }));
    const purpose = await screen.findByLabelText("What is your rabbit for?");
    await vi.waitFor(() => expect(client.drafts.create).toHaveBeenCalledWith(expect.objectContaining({ source: "blank" })));
    expect((purpose as HTMLTextAreaElement).value).toBe("");
  });

  it("asks the owner which draft to open at capacity", async () => {
    const client = fakeClient();
    vi.mocked(client.drafts.list).mockResolvedValue([discoveryDraft]);
    client.drafts.create.mockRejectedValue(new RabbitsClientError("capacity"));
    openTemplates(client);
    fireEvent.click(await screen.findByRole("button", { name: "Start from scratch" }));
    const resume = await screen.findByRole("button", { name: /Resume Scout/ });
    expect(screen.queryByText(/Picked up your unfinished rabbit/)).toBeNull();
    fireEvent.click(resume);
    expect(await screen.findByText(/Picked up your unfinished rabbit/)).toBeTruthy();
    expect(screen.getByLabelText("What is your rabbit for?")).toHaveProperty("value", "Find new projects");
    expect(client.drafts.discard).not.toHaveBeenCalled();
  });

  it("lets the owner discard a draft at capacity to start fresh, with a bounded label (spec: Resume or Discard)", async () => {
    const client = fakeClient();
    vi.mocked(client.drafts.list).mockResolvedValue([discoveryDraft]);
    client.drafts.create.mockRejectedValueOnce(new RabbitsClientError("capacity"));
    openTemplates(client);
    fireEvent.click(await screen.findByRole("button", { name: "Start from scratch" }));
    fireEvent.click(await screen.findByRole("button", { name: /Discard Scout/ }));
    // Discard is destructive: it asks once, and Keep backs out.
    expect(client.drafts.discard).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(screen.queryByRole("button", { name: "Yes, discard" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Discard Scout/ }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, discard" }));
    await vi.waitFor(() => expect(client.drafts.discard).toHaveBeenCalledWith(discoveryDraft.draftId, discoveryDraft.revision));
    // The start is retried once the slot is free.
    await vi.waitFor(() => expect(client.drafts.create).toHaveBeenCalledTimes(2));
  });
});
