// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HatchDraftSchema, MATRIX_RABBIT_ID, MATRIX_RABBIT_LOOK, RabbitProfileSchema, RabbitSummarySchema, type RabbitSummary } from "../../../packages/contracts/src/rabbits/index.js";
import { templatePayload, templateSummaries } from "../../../packages/gateway/src/rabbits/template-catalog.js";
import { RabbitsHome } from "../../../packages/ui/src/rabbits/RabbitsHome.js";
import { rabbitMenuItems } from "../../../packages/ui/src/rabbits/rabbit-menu-model.js";
import { RabbitsClientError, type RabbitsClient } from "../../../packages/ui/src/rabbits/rabbits-client.js";
import { createStudioRabbitNavigation } from "../../../packages/ui/src/rabbits/studio-rabbit-navigation.js";
import { RETIRE_UNDO_MS } from "../../../packages/ui/src/rabbits/use-retire-undo.js";

const now = new Date().toISOString();
const rabbit = (overrides: Partial<RabbitSummary>): RabbitSummary => RabbitSummarySchema.parse({
  rabbitId: "bot_0123456789abcdef", handle: "pixel", name: "Pixel", career: "Assistant", isMatrixRabbit: false, scope: "personal",
  look: { colour: "sky", ears: "up", eyes: "pill", accessory: "headphones" }, status: { state: "idle", asOf: now },
  home: { computerId: null, label: "Main", kind: "matrix" }, today: { kind: "unknown" }, revision: 2, createdAt: now, updatedAt: now, ...overrides,
});
const theRabbit = rabbit({ rabbitId: MATRIX_RABBIT_ID, handle: "the-rabbit", name: "The rabbit", isMatrixRabbit: true, look: MATRIX_RABBIT_LOOK });
const pixel = rabbit({});

function fakeClient(archive: RabbitsClient["archive"]) {
  return {
    list: vi.fn(async () => ({ rabbits: [theRabbit, pixel], nextCursor: null, asOf: now })),
    archive: vi.fn(archive),
    warrens: { list: vi.fn(async () => []) },
    templates: vi.fn(async () => []),
  } as unknown as RabbitsClient & { archive: ReturnType<typeof vi.fn> };
}

function profileClient(needsYou: RabbitsClient["needsYou"] = async () => []) {
  return Object.assign(fakeClient(async () => undefined), {
    profile: vi.fn(async () => RabbitProfileSchema.parse({
      ...pixel, pronouns: null, purpose: null, aspirations: [], traitChips: [], autonomy: "ask_risky", actionOverrides: {}, pausedUntil: null,
      sliders: { careful_bold: 50, concise_thorough: 50, asks_does: 50, formal_casual: 50 },
    })),
    memory: { list: vi.fn(async () => []) },
    lifeEvents: vi.fn(async () => []),
    skills: vi.fn(async () => []),
    needsYou,
  });
}

function hatchClient() {
  const draft = HatchDraftSchema.parse({ draftId: "hdr_0123456789abcdef", step: "purpose", source: "blank", payload: {},
    revision: 1, createdAt: now, updatedAt: now, expiresAt: now, hatchedRabbitId: null });
  return Object.assign(fakeClient(async () => undefined), {
    templates: vi.fn(async () => []),
    drafts: { list: vi.fn(async () => [draft]) },
  });
}

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

async function renderHome(client: RabbitsClient) {
  const computers = [{ id: "main", label: "Main", client }];
  render(<RabbitsHome computers={computers} />);
  await screen.findByRole("button", { name: /^Pixel, Assistant, Idle$/ });
}

describe("Rabbits computer ownership", () => {
  it("keeps New rabbit on the computer selected when the flow opened", async () => {
    const first = hatchClient();
    const second = hatchClient();
    const restored = hatchClient();
    const { rerender } = render(<RabbitsHome computers={[{ id: "computer:main", label: "Main", client: first }]} initialView="hatch" />);
    await screen.findByLabelText("What is your rabbit for?");
    expect(first.drafts.list).toHaveBeenCalledOnce();
    await act(async () => { rerender(<RabbitsHome computers={[{ id: "computer:other", label: "Other", client: second }]} initialView="hatch" />); });
    expect(second.drafts.list).not.toHaveBeenCalled();
    expect(screen.getByText("Switch back to the computer where you started this draft.")).toBeTruthy();
    await act(async () => { rerender(<RabbitsHome computers={[{ id: "computer:main", label: "Main", client: restored }]} initialView="hatch" />); });
    await screen.findByLabelText("What is your rabbit for?");
    expect(restored.drafts.list).toHaveBeenCalledOnce();
    expect(first.drafts.list).toHaveBeenCalledOnce();
  });

  it("does not mention a draft when templates were opened on another computer (UI review nit)", async () => {
    const first = Object.assign(hatchClient(), { templates: vi.fn(async () => []) });
    const second = Object.assign(hatchClient(), { templates: vi.fn(async () => []) });
    const { rerender } = render(<RabbitsHome computers={[{ id: "computer:main", label: "Main", client: first }]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Templates" }));
    await act(async () => { rerender(<RabbitsHome computers={[{ id: "computer:other", label: "Other", client: second }]} />); });
    expect(screen.getByText("Switch back to the computer where you opened templates.")).toBeTruthy();
    expect(screen.queryByText(/this draft/)).toBeNull();
  });

  it("marks the sidebar's Rabbit templates row as the current page while templates are open (34.1)", async () => {
    const client = Object.assign(hatchClient(), { templates: vi.fn(async () => []) });
    render(<RabbitsHome computers={[{ id: "computer:main", label: "Main", client }]} />);
    const sidebar = await screen.findByRole("navigation", { name: "Rabbits" });
    const row = within(sidebar).getByRole("button", { name: /Rabbit templates/ });
    expect(row.getAttribute("aria-current")).toBeNull();
    fireEvent.click(row);
    await waitFor(() => expect(within(sidebar).getByRole("button", { name: /Rabbit templates/ }).getAttribute("aria-current")).toBe("page"));
    expect(within(sidebar).getByRole("button", { name: /New rabbit/ }).getAttribute("aria-current")).toBeNull();
  });

  it("keeps the sidebar search query when the sidebar moves into the Studio rail and back (UI review nit)", async () => {
    const client = Object.assign(hatchClient(), { templates: vi.fn(async () => []) });
    const computers = [{ id: "computer:main", label: "Main", client }];
    const rail = document.createElement("div");
    document.body.appendChild(rail);
    const { rerender } = render(<RabbitsHome computers={computers} navigationTarget={null} />);
    fireEvent.change(await screen.findByRole("searchbox", { name: "Search rabbits" }), { target: { value: "pix" } });
    await act(async () => { rerender(<RabbitsHome computers={computers} navigationTarget={rail} />); });
    expect(within(rail).getByRole("searchbox", { name: "Search rabbits" })).toHaveProperty("value", "pix");
    rail.remove();
  });

  it("passes the profile's owning computer and chat ID to the host", async () => {
    const onOpenChat = vi.fn();
    const client = profileClient(async () => [{
      itemId: "task_ny000002", need: "budget", title: "Out of budget for today", cause: "It reached its daily budget.",
      fix: { kind: "raise_budget", chatId: "chat_needsyou01" }, since: now,
    }]);
    render(<RabbitsHome computers={[{ id: "computer:second", label: "Second", client }]} onOpenChat={onOpenChat} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Pixel, Assistant, Idle$/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Raise budget" }));
    expect(onOpenChat).toHaveBeenCalledWith("computer:second", "chat_needsyou01");
  });
});

describe("Studio Rabbit navigation", () => {
  it("keeps the scratch draft visible after a failed save and starts the template after retry", async () => {
    const scratch = hatchClient();
    const [existing] = await scratch.drafts.list();
    scratch.drafts.list.mockClear();
    const templateId = "support-replies";
    const draft = HatchDraftSchema.parse({
      ...existing, draftId: "hdr_supportdraft0001", source: "template", templateId, payload: templatePayload(templateId),
    });
    const create = vi.fn(async () => draft);
    const saved = HatchDraftSchema.parse({ ...existing, revision: 2, payload: { purpose: "My own purpose" } });
    const retry = Promise.withResolvers<typeof saved>();
    const update = vi.fn(async () => saved).mockRejectedValueOnce(new RabbitsClientError("network"))
      .mockImplementationOnce(() => retry.promise);
    const discard = vi.fn();
    const client = Object.assign(scratch, {
      templates: vi.fn(async () => templateSummaries()),
      drafts: { list: vi.fn(async (_signal?: AbortSignal, query?: { templateId?: string }) => query ? [] : [existing]), create, update, discard },
    });
    render(<RabbitsHome computers={[{ id: "main", label: "Main", client }]} initialView="hatch" studio />);

    const purpose = await screen.findByRole("textbox", { name: "What is your rabbit for?" });
    const button = await screen.findByRole("button", { name: "Support replies" });
    expect(await screen.findByRole("button", { name: "CI medic" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Recruiter" })).toBeNull();
    fireEvent.change(purpose, { target: { value: "My own purpose" } });
    fireEvent.click(button);

    expect(await screen.findByText("Your input is kept here, but it didn't save yet.")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "What is your rabbit for?" })).toHaveProperty("value", "My own purpose");
    expect(create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Support replies" }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(create).not.toHaveBeenCalled();
    await act(async () => { retry.resolve(saved); });

    await waitFor(() => expect(screen.getByRole("textbox", { name: "What is your rabbit for?" })).toHaveProperty("value", draft.payload.purpose));
    expect(update).toHaveBeenCalledWith(existing.draftId, { baseRevision: 1, payload: { purpose: "My own purpose" } });
    expect(create).toHaveBeenCalledWith({ clientRequestId: expect.any(String), source: "template", templateId });
    expect(discard).not.toHaveBeenCalled();
    const preview = within(screen.getByRole("complementary", { name: "Preview" }));
    expect(preview.getByText("Draft from Support replies")).toBeTruthy();
    expect(preview.getByText("New message")).toBeTruthy();
    expect(preview.getByText("Off")).toBeTruthy();
    expect(screen.getByText("First-task preview is unavailable on this computer.")).toBeTruthy();
  });

  it("finds rabbits in the sidebar and opens the template catalog from the gallery", async () => {
    const client = hatchClient();
    await renderHome(client);
    const sidebar = within(screen.getByRole("navigation", { name: "Rabbits" }));
    fireEvent.change(sidebar.getByRole("searchbox", { name: "Search rabbits" }), { target: { value: "PIXEL" } });
    expect(sidebar.getByRole("button", { name: "Pixel, Idle" })).toBeTruthy();
    expect(sidebar.queryByRole("button", { name: "The rabbit, Idle" })).toBeNull();
    expect(screen.getByRole("button", { name: "The rabbit, Assistant, Idle" })).toBeTruthy();
    // The sidebar reads the catalog size once; opening Templates loads the catalog exactly once more.
    await waitFor(() => expect(client.templates).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Templates", exact: true }));
    expect(await screen.findByRole("button", { name: "Start from scratch" })).toBeTruthy();
    expect(client.templates).toHaveBeenCalledTimes(2);
    expect(client.drafts.list).not.toHaveBeenCalled();
    fireEvent.click(sidebar.getByRole("button", { name: "New rabbit" }));
    expect(await screen.findByLabelText("What is your rabbit for?")).toBeTruthy();
    expect(client.drafts.list).toHaveBeenCalledOnce();
  });

  it("uses the mounted rail only while active and follows the same profile selection through both layouts", async () => {
    const navigation = createStudioRabbitNavigation();
    const computers = [{ id: "main", label: "Main", client: profileClient() }];
    function Host({ active, mounted }: { active: boolean; mounted: boolean }) {
      const target = navigation.useTarget(active);
      return <>
        <aside aria-label="Studio rail pane">{mounted ? <navigation.Pane /> : null}</aside>
        <main aria-label="Rabbits tab"><RabbitsHome studio computers={computers} navigationTarget={target} /></main>
      </>;
    }
    const { rerender } = render(<Host active mounted={false} />);
    const tab = within(screen.getByRole("main", { name: "Rabbits tab" }));
    const rail = within(screen.getByRole("complementary", { name: "Studio rail pane" }));
    expect(await tab.findByRole("navigation", { name: "Rabbits" })).toBeTruthy();
    expect(rail.queryByRole("navigation", { name: "Rabbits" })).toBeNull();
    const card = (await tab.findByRole("button", { name: /^Pixel, Assistant, Idle$/ })).closest("article")!;
    fireEvent.contextMenu(card);
    const menu = await screen.findByRole("menu");
    expect(menu.getAttribute("data-rabbits-studio")).toBe("true");
    fireEvent.keyDown(menu, { key: "Escape" });
    rerender(<Host active mounted />);
    fireEvent.click(await rail.findByRole("button", { name: "Pixel, Idle" }));
    expect(await tab.findByRole("heading", { name: "Pixel" })).toBeTruthy();
    expect(rail.getByRole("button", { name: "Pixel, Idle" }).getAttribute("aria-current")).toBe("page");
    expect(tab.queryByRole("navigation", { name: "Rabbits" })).toBeNull();
    rerender(<Host active={false} mounted />);
    expect(rail.queryByRole("navigation", { name: "Rabbits" })).toBeNull();
    expect(tab.getByRole("button", { name: "Pixel, Idle" }).getAttribute("aria-current")).toBe("page");
  });
});

describe("Retire with Undo (FR-35, coyote time)", () => {
  it("hides the card at once and sends nothing if Undo comes within 5 s", async () => {
    const client = fakeClient(async () => undefined);
    await renderHome(client);
    fireEvent.contextMenu(screen.getByRole("button", { name: /^Pixel, Assistant, Idle$/ }).closest("article")!);
    expect((await screen.findByRole("menu")).hasAttribute("data-rabbits-studio")).toBe(false);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Retire" }));
    expect(screen.queryByRole("button", { name: /^Pixel, Assistant, Idle$/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    act(() => { vi.advanceTimersByTime(RETIRE_UNDO_MS + 100); });
    expect(client.archive).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Pixel, Assistant, Idle$/ })).toBeTruthy();
  });

  it("sends archive after the window, and brings the card back with an error if the server refuses", async () => {
    const client = fakeClient(async () => { throw new Error("refused"); });
    await renderHome(client);
    fireEvent.contextMenu(screen.getByRole("button", { name: /^Pixel, Assistant, Idle$/ }).closest("article")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Retire" }));
    await act(async () => { vi.advanceTimersByTime(RETIRE_UNDO_MS + 10); });
    expect(client.archive).toHaveBeenCalledWith(pixel.rabbitId, pixel.revision);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Pixel couldn't be retired"));
    expect(screen.getByRole("button", { name: /^Pixel, Assistant, Idle$/ })).toBeTruthy();
  });
});

describe("restored rabbits (Codex P1)", () => {
  it("keeps a retired rabbit hidden in stale lists, and shows it again when a fresher list still has it (restored elsewhere)", async () => {
    let restored = false;
    let respond: () => void = () => undefined;
    const client = fakeClient(async () => undefined);
    client.list = vi.fn(async () => {
      if (!restored) return { rabbits: [theRabbit, pixel], nextCursor: null, asOf: now };
      // The refresh after the retire: answered only when the test says so (a restore landed meanwhile).
      await new Promise<void>((resolve) => { respond = resolve; });
      return { rabbits: [theRabbit, pixel], nextCursor: null, asOf: now };
    }) as never;
    await renderHome(client);
    fireEvent.contextMenu(screen.getByRole("button", { name: /^Pixel, Assistant, Idle$/ }).closest("article")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Retire" }));
    restored = true;
    await act(async () => { vi.advanceTimersByTime(RETIRE_UNDO_MS + 10); });
    expect(client.archive).toHaveBeenCalled();
    // The list fetched before the retire committed still has Pixel: it stays hidden.
    expect(screen.queryByRole("button", { name: /^Pixel, Assistant, Idle$/ })).toBeNull();
    await act(async () => { respond(); });
    expect(await screen.findByRole("button", { name: /^Pixel, Assistant, Idle$/ })).toBeTruthy();
  });
});

describe("rabbit menu (L10.5)", () => {
  it("never offers Retire for The rabbit", () => {
    const actions = { onOpen: () => undefined, onPauseToggle: () => undefined, onRetire: () => undefined };
    expect(rabbitMenuItems(theRabbit, actions).map((item) => item.label)).toEqual(["Open", "Pause"]);
    expect(rabbitMenuItems(pixel, actions).map((item) => item.label)).toEqual(["Open", "Pause", "Retire"]);
    expect(rabbitMenuItems(rabbit({ status: { state: "paused", asOf: now, pausedUntil: "2099-01-01T00:00:00.000Z" } }), actions)[1]!.label).toBe("Resume");
  });
});
