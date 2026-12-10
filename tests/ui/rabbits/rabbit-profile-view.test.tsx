// @vitest-environment jsdom
import React from "react";
import { createMatrixClient } from "@matrix-os/client";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RabbitPatchRequestSchema, RabbitProfileSchema, type RabbitPatchRequest, type RabbitProfile } from "../../../packages/contracts/src/rabbits/index.js";
import { RabbitProfileView } from "../../../packages/ui/src/rabbits/RabbitProfileView.js";
import { createRabbitsClient, type RabbitMutation, type RabbitsClient } from "../../../packages/ui/src/rabbits/rabbits-client.js";
import { PROFILE_SAVE_DEBOUNCE_MS } from "../../../packages/ui/src/rabbits/use-rabbit-profile.js";
import { chooseOption } from "./select-support.js";

const at = new Date().toISOString();
const profile = (revision: number, overrides: Partial<RabbitProfile> = {}) => RabbitProfileSchema.parse({
  rabbitId: "bot_0123456789abcdef", handle: "pixel", name: "Pixel", career: "Frontend engineer", isMatrixRabbit: false, scope: "personal",
  look: { colour: "sky", ears: "up", eyes: "pill", accessory: "headphones" }, status: { state: "working", asOf: at },
  home: { computerId: null, label: "This computer", kind: "matrix" }, today: { kind: "unknown" }, revision, createdAt: at, updatedAt: at,
  pronouns: "they/them", purpose: null, aspirations: ["Ship the landing page"], traitChips: ["Tidy"], autonomy: "act_report", actionOverrides: {}, pausedUntil: null,
  sliders: { careful_bold: 30, concise_thorough: 70, asks_does: 60, formal_casual: 80 }, ...overrides,
});

function client(update: (patch: RabbitPatchRequest) => Promise<RabbitMutation>) {
  const call = (_rabbitId: string, patch: RabbitPatchRequest) => update(patch);
  return {
    profile: vi.fn(async () => profile(3)),
    list: vi.fn(async () => ({ rabbits: [], nextCursor: null, asOf: at })),
    lifeEvents: vi.fn(async () => [{ kind: "hatched" as const, at, label: "Hatched" }]),
    skills: vi.fn(async () => [{ area: "Frontend", level: 1, progress: 0, points: 0, caption: null }]),
    needsYou: vi.fn(async () => []),
    activity: vi.fn(async () => ({ runs: [{ taskId: "task_run000001", startedAt: at, tookMs: 65_000, trigger: "schedule" as const, status: "completed" as const, pendingApproval: false }], nextCursor: null })),
    runDetail: vi.fn(async () => ({ run: { taskId: "task_run000001", startedAt: at, tookMs: 65_000, trigger: "schedule" as const, status: "completed" as const, pendingApproval: false },
      truncated: false, steps: [], approval: null })),
    update: vi.fn(call),
    memory: { list: vi.fn(async () => []) },
  } as unknown as RabbitsClient & { update: ReturnType<typeof vi.fn> };
}

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

/** The R.2 profile is read-only until the header's Edit opens today's editors. */
async function openEditor() {
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
}

describe("RabbitProfileView (R.2)", () => {
  it("renders identity, traits, honest empty needs and skills, and life events", async () => {
    render(<RabbitProfileView client={client(async () => ({ ok: true, profile: profile(4) }))} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    expect(await screen.findByRole("heading", { name: /Pixel/ })).toBeTruthy();
    expect(screen.getByText("Career · Frontend engineer")).toBeTruthy();
    expect(screen.getByText("Autonomy · Act and report")).toBeTruthy();
    expect(await screen.findByText("Level 1 · No measured results yet")).toBeTruthy();
    expect(screen.getByText("Not measured yet.")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Traits" })).getByText("Mostly careful")).toBeTruthy();
    await openEditor();
    expect(screen.getByRole("slider", { name: "Careful to Bold" }).getAttribute("aria-valuetext")).toBe("Mostly careful");
    expect(await screen.findByText(/^Hatched ·/)).toBeTruthy();
  });

  it("opens 34.6 Triggers and schedule from the profile tabs", async () => {
    const fake = Object.assign(client(async () => ({ ok: true, profile: profile(4) })), { routineDay: vi.fn(async () => ({ blocks: [], frequent: [] })) });
    render(<RabbitProfileView client={fake} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    fireEvent.click(await screen.findByRole("tab", { name: "Triggers" }));
    expect(await screen.findByRole("heading", { name: "Triggers and schedule" })).toBeTruthy();
    expect(fake.routineDay).toHaveBeenCalledOnce();
  });

  it("shows the header and inventory the way live Figma R.2 does", async () => {
    const working = profile(4, { status: { state: "working", asOf: at }, workIdentity: { email: "pixel@example.com", slack: "@pixel" } });
    const view = client(async () => ({ ok: true, profile: working }));
    Object.assign(view, { profile: vi.fn(async () => working) });
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    await screen.findByRole("heading", { name: /Pixel/ });
    // A plain plush head: status reads from the chip, not a marker on the avatar.
    expect(document.querySelector(".matrix-rabbit-profile-head .matrix-rabbit-avatar-dot")).toBeNull();
    expect(screen.getByText("Working on This computer")).toBeTruthy();
    // Inventory: where it runs and the work identities it acts with, as tiles. Spend lives on the card, not here.
    const inventory = screen.getByRole("list", { name: "Inventory" });
    expect(within(inventory).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["This computer", "pixel@", "@pixel"]);
    expect(inventory.textContent).not.toContain("Today");
  });

  it("applies a slider edit at once and saves it once after the debounce", async () => {
    const view = client(async (patch) => ({ ok: true, profile: profile(4, { sliders: patch.sliders! }) }));
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    await openEditor();
    const slider = await screen.findByRole("slider", { name: "Careful to Bold" });
    fireEvent.change(slider, { target: { value: "90" } });
    expect(slider.getAttribute("aria-valuetext")).toBe("Very bold");
    expect(view.update).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(PROFILE_SAVE_DEBOUNCE_MS + 10); });
    expect(view.update).toHaveBeenCalledTimes(1);
    expect(view.update.mock.calls[0]![1]).toMatchObject({ baseRevision: 3, sliders: { careful_bold: 90 } });
  });

  it("still saves an edit when the view closes inside the debounce", async () => {
    const view = client(async (patch) => ({ ok: true, profile: profile(4, { sliders: patch.sliders! }) }));
    const { unmount } = render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    await openEditor();
    fireEvent.change(await screen.findByRole("slider", { name: "Careful to Bold" }), { target: { value: "90" } });
    unmount();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(view.update).toHaveBeenCalledTimes(1);
    expect(view.update.mock.calls[0]![1]).toMatchObject({ baseRevision: 3, sliders: { careful_bold: 90 } });
  });

  it("does not save on leave while a conflict is unresolved", async () => {
    const view = client(async () => ({ ok: false, conflict: profile(9) }));
    const { unmount } = render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    await openEditor();
    fireEvent.change(await screen.findByRole("slider", { name: "Careful to Bold" }), { target: { value: "90" } });
    await act(async () => { vi.advanceTimersByTime(PROFILE_SAVE_DEBOUNCE_MS + 10); await Promise.resolve(); });
    expect(await screen.findByText(/changed somewhere else/)).toBeTruthy();
    unmount();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(view.update).toHaveBeenCalledTimes(1);
  });

  it("brings unsaved edits back as a conflict when the profile is opened again (Codex P1)", async () => {
    const view = client(async () => ({ ok: false, conflict: profile(9) }));
    const first = render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    await openEditor();
    fireEvent.change(await screen.findByRole("slider", { name: "Careful to Bold" }), { target: { value: "90" } });
    await act(async () => { vi.advanceTimersByTime(PROFILE_SAVE_DEBOUNCE_MS + 10); await Promise.resolve(); });
    await screen.findByText(/changed somewhere else/);
    first.unmount();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    expect(await screen.findByText(/changed somewhere else/)).toBeTruthy();
    // The reopened profile is read-only but still shows the unsaved value; Edit brings the slider back on it.
    expect(within(screen.getByRole("region", { name: "Traits" })).getByText("Very bold")).toBeTruthy();
    await openEditor();
    expect(screen.getByRole("slider", { name: "Careful to Bold" }).getAttribute("value")).toBe("90");
    expect(view.update).toHaveBeenCalledTimes(1);
  });

  it("still saves an edit made while a save was running, after that save returns", async () => {
    let finish: () => void = () => undefined;
    const view = client((patch) => new Promise((resolve) => {
      finish = () => resolve({ ok: true, profile: profile(4, { sliders: patch.sliders! }) });
    }));
    const { unmount } = render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    await openEditor();
    const slider = await screen.findByRole("slider", { name: "Careful to Bold" });
    fireEvent.change(slider, { target: { value: "90" } });
    await act(async () => { vi.advanceTimersByTime(PROFILE_SAVE_DEBOUNCE_MS + 10); });
    fireEvent.change(screen.getByRole("slider", { name: "Careful to Bold" }), { target: { value: "10" } });
    unmount();
    await act(async () => { finish(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(view.update).toHaveBeenCalledTimes(2);
    expect(view.update.mock.calls[1]![1]).toMatchObject({ baseRevision: 4, sliders: { careful_bold: 10 } });
  });

  it("does not replay an acknowledged save on leave when another window wrote after it (Codex r6 P1-1)", async () => {
    let finish: () => void = () => undefined;
    // The server applies ours (rev 4), then another window writes careful_bold 40 (rev 5) before our readback.
    const view = client(() => new Promise((resolve) => {
      finish = () => resolve({ ok: true, profile: profile(5, { sliders: { careful_bold: 40, concise_thorough: 70, asks_does: 60, formal_casual: 80 } }) });
    }));
    const { unmount } = render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    await openEditor();
    fireEvent.change(await screen.findByRole("slider", { name: "Careful to Bold" }), { target: { value: "90" } });
    await act(async () => { vi.advanceTimersByTime(PROFILE_SAVE_DEBOUNCE_MS + 10); });
    unmount();
    await act(async () => { finish(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(view.update).toHaveBeenCalledTimes(1);
  });

  it("queues Pause behind a save and retries it on the fresher revision", async () => {
    const view = client(async (patch) => ({ ok: true, profile: profile(4, { sliders: patch.sliders! }) }));
    const pause = vi.fn(async (_id: string, revision: number) => revision === 4
      ? { ok: true as const, profile: profile(5, { status: { state: "paused", asOf: at }, pausedUntil: "9999-12-31T00:00:00.000Z" }) }
      : { ok: false as const, conflict: profile(4) });
    Object.assign(view, { pause });
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    await openEditor();
    fireEvent.change(await screen.findByRole("slider", { name: "Careful to Bold" }), { target: { value: "90" } });
    await act(async () => { vi.advanceTimersByTime(PROFILE_SAVE_DEBOUNCE_MS + 10); });
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    await act(async () => { await vi.runAllTimersAsync(); });
    expect(pause).toHaveBeenCalledWith("bot_0123456789abcdef", 4);
    expect(pause.mock.calls.every(([, revision]) => revision === 4)).toBe(true);
  });

  it("keeps the user's value on conflict and resubmits with Use mine", async () => {
    const view = client(async (patch) => patch.baseRevision === 3
      ? { ok: false, conflict: profile(5, { sliders: { careful_bold: 10, concise_thorough: 70, asks_does: 60, formal_casual: 80 } }) }
      : { ok: true, profile: profile(6, { sliders: patch.sliders! }) });
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    await openEditor();
    const slider = await screen.findByRole("slider", { name: "Careful to Bold" });
    fireEvent.change(slider, { target: { value: "90" } });
    await act(async () => { vi.advanceTimersByTime(PROFILE_SAVE_DEBOUNCE_MS + 10); });
    expect(await screen.findByText(/changed somewhere else/)).toBeTruthy();
    expect((slider as HTMLInputElement).value).toBe("90");
    fireEvent.click(screen.getByRole("button", { name: "Use mine" }));
    await act(async () => { vi.advanceTimersByTime(PROFILE_SAVE_DEBOUNCE_MS + 10); });
    expect(view.update).toHaveBeenCalledTimes(2);
    expect(view.update.mock.calls[1]![1]).toMatchObject({ baseRevision: 5, sliders: { careful_bold: 90 } });
  });
});

describe("R.2 profile is read-only until Edit (visual QA P1)", () => {
  const pinned = { itemId: "mem_0123456789abcdef", kind: "fact", content: "Prefers 2-column cards on mobile", source: "chat", confirmed: true, pinned: true, revision: 1, updatedAt: at };
  const plain = { itemId: "mem_0123456789abcdee", kind: "fact", content: "Hero image under 200 KB", source: "web", confirmed: true, pinned: false, revision: 1, updatedAt: at };
  const working = profile(3, { role: "Landing page owner", reportsTo: { kind: "person", ref: "Hamed" },
    workHours: { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00", tz: "Europe/Berlin" } });
  function readOnlyClient() {
    const view = client(async () => ({ ok: true, profile: profile(4) }));
    vi.mocked(view.profile).mockResolvedValue(working);
    Object.assign(view, { memory: { list: vi.fn(async () => [pinned, plain]), edit: vi.fn(), pin: vi.fn() } });
    return view;
  }
  function expectNoEditors() {
    expect(screen.queryAllByRole("slider")).toEqual([]);
    expect(screen.queryAllByRole("textbox")).toEqual([]);
    expect(screen.queryAllByRole("combobox")).toEqual([]);
    expect(screen.queryByRole("radiogroup", { name: "Autonomy level" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^(Pin|Unpin)$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove Tidy" })).toBeNull();
  }

  it("shows traits, autonomy, work and memories as text with no editors", async () => {
    render(<RabbitProfileView client={readOnlyClient()} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    expect(await screen.findByText("Prefers 2-column cards on mobile")).toBeTruthy();
    expectNoEditors();
    expect(screen.getByRole("button", { name: "Edit" }).getAttribute("aria-pressed")).toBe("false");
    const traits = screen.getByRole("region", { name: "Traits" });
    expect(within(traits).getByText("Tidy")).toBeTruthy();
    expect(within(traits).getByText("Mostly careful")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Autonomy" })).getByText("Act and report")).toBeTruthy();
    const work = screen.getByRole("region", { name: "Work" });
    expect(work.textContent).toContain("Landing page owner");
    expect(work.textContent).toContain("Weekdays 9:00–18:00");
    expect(work.textContent).toContain("Hamed");
    const memories = screen.getByRole("region", { name: "Memories" });
    expect(within(memories).getAllByRole("listitem")[0]!.textContent).toContain("Pinned");
    expect(within(memories).getAllByRole("listitem")[1]!.textContent).not.toContain("Pinned");
  });

  it("hides Work when nothing about the work is set", async () => {
    render(<RabbitProfileView client={client(async () => ({ ok: true, profile: profile(4) }))} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    await screen.findByRole("button", { name: "Edit" });
    expect(screen.queryByRole("region", { name: "Work" })).toBeNull();
  });

  it("Edit reveals today's editors and Done puts the read-only profile back", async () => {
    render(<RabbitProfileView client={readOnlyClient()} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    await screen.findByText("Prefers 2-column cards on mobile");
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const done = screen.getByRole("button", { name: "Done" });
    expect(done.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("slider", { name: "Careful to Bold" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Add a trait" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Role" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Works" })).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "Autonomy level" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Unpin" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pin" })).toBeTruthy();
    fireEvent.click(done);
    expectNoEditors();
    expect(screen.getByRole("button", { name: "Edit" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("offers Edit only on the Profile tab", async () => {
    render(<RabbitProfileView client={readOnlyClient()} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    await screen.findByRole("button", { name: "Edit" });
    fireEvent.click(screen.getByRole("tab", { name: "Simple" }));
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });
});

describe("Rabbit profile work fields", () => {
  it("keeps Work edits on a 409 and autosaves them against the newer revision with Use mine", async () => {
    const current = profile(5, { role: "Triage lead", workIdentity: { email: "triage@example.com" } });
    const request = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith("/api/v1/rabbits.profile")) return Response.json({ ok: true, result: { profile: current } });
      expect(String(url)).toBe("https://matrix.test/vm/alice/~runtime/build/api/v1/rabbits.update");
      const { rabbitId, patch } = JSON.parse(String(init?.body)) as { rabbitId: unknown; patch: unknown };
      expect(rabbitId).toBe(current.rabbitId);
      const { baseRevision, ...fields } = RabbitPatchRequestSchema.parse(patch);
      if (baseRevision !== current.revision) return Response.json({ ok: false, error: { code: "conflict" } }, { status: 409 });
      return Response.json({ ok: true, result: { profile: profile(6, fields) } });
    });
    const matrix = createMatrixClient({
      platformUrl: "https://matrix.test", gatewayUrl: "https://matrix.test/vm/alice/~runtime/build",
      localSlot: "build", auth: { kind: "session" }, fetch: request,
    });
    const transport = createRabbitsClient(matrix.computer("build").rabbits);
    const view = client((patch) => transport.update("bot_0123456789abcdef", patch));
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);

    await openEditor();
    fireEvent.change(await screen.findByLabelText("Role"), { target: { value: "Support lead" } });
    fireEvent.change(screen.getByLabelText("Work email"), { target: { value: "pixel@example.com" } });
    fireEvent.change(screen.getByLabelText("Slack"), { target: { value: "@pixel" } });
    expect(view.update).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(PROFILE_SAVE_DEBOUNCE_MS + 10); });
    const work = { role: "Support lead", workIdentity: { email: "pixel@example.com", slack: "@pixel" } };
    expect(view.update).toHaveBeenNthCalledWith(1, "bot_0123456789abcdef", { baseRevision: 3, ...work });
    const useMine = await screen.findByRole("button", { name: "Use mine" });
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      "https://matrix.test/vm/alice/~runtime/build/api/v1/rabbits.update",
      "https://matrix.test/vm/alice/~runtime/build/api/v1/rabbits.profile",
    ]);
    expect((screen.getByLabelText("Role") as HTMLInputElement).value).toBe(work.role);
    expect((screen.getByLabelText("Work email") as HTMLInputElement).value).toBe(work.workIdentity.email);
    expect((screen.getByLabelText("Slack") as HTMLInputElement).value).toBe(work.workIdentity.slack);
    fireEvent.click(useMine);
    await act(async () => { await vi.advanceTimersByTimeAsync(PROFILE_SAVE_DEBOUNCE_MS + 10); });
    expect(view.update).toHaveBeenNthCalledWith(2, "bot_0123456789abcdef", { baseRevision: 5, ...work });
    expect(screen.queryByRole("button", { name: "Use mine" })).toBeNull();
    expect(screen.getByText("Shared computer")).toBeTruthy();
  });

  it("keeps invalid edits local and clears a role and the last identity with null", async () => {
    const starting = profile(3, { role: "Support lead", workIdentity: { slack: "@pixel" }, employee: true,
      home: { computerId: "matrix-pixel", label: "Pixel’s computer", kind: "matrix", dedicated: true } });
    const view = client(async ({ baseRevision, ...fields }) => ({ ok: true, profile: profile(baseRevision + 1, { home: starting.home, ...fields }) }));
    vi.mocked(view.profile).mockResolvedValue(starting);
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    await openEditor();
    const slack = await screen.findByLabelText("Slack");
    expect(screen.getByText("Own computer")).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByText("Employee")).toBeNull();
    fireEvent.change(slack, { target: { value: "pixel" } });
    expect(slack.getAttribute("aria-invalid")).toBe("true");
    await act(async () => { await vi.advanceTimersByTimeAsync(PROFILE_SAVE_DEBOUNCE_MS + 10); });
    expect(view.update).not.toHaveBeenCalled();
    fireEvent.change(slack, { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Role"), { target: { value: "" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(PROFILE_SAVE_DEBOUNCE_MS + 10); });
    expect(view.update).toHaveBeenCalledExactlyOnceWith("bot_0123456789abcdef", { baseRevision: 3, role: null, workIdentity: null });
  });

  it("reports a shared computer when an older profile has a dedicated marker without a computer ID", async () => {
    const view = client(async () => ({ ok: true, profile: profile(4) }));
    view.profile = async () => profile(3, { home: { computerId: null, label: "Main", kind: "matrix", dedicated: true } });
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    await openEditor();
    expect(await screen.findByText("Shared computer")).toBeTruthy();
  });
});

describe("AutonomyControl matches live Figma R.11", () => {
  it("uses the R.11 labels and offers Never, which saves a Deny rule", async () => {
    const view = client(async () => ({ ok: true, profile: profile(4) }));
    const setAutonomy = vi.fn(async () => ({ ok: true as const, profile: profile(4, { actionOverrides: { push_main: { rule: "deny" } } }) }));
    (view as unknown as { setAutonomy: typeof setAutonomy }).setAutonomy = setAutonomy;
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    await openEditor();
    await screen.findByRole("combobox", { name: "Merge a PR" });
    expect(screen.getAllByRole("radio").map((radio) => radio.textContent))
      .toEqual(["Ask before everything", "Ask before risky", "Act and report", "Full autonomy"]);
    expect(screen.getByRole("combobox", { name: "Message people outside the team" })).toBeTruthy();
    await chooseOption("Push to main", "Never");
    await act(async () => { await Promise.resolve(); });
    expect(setAutonomy).toHaveBeenCalledWith("bot_0123456789abcdef", expect.objectContaining({ overrides: { push_main: { rule: "deny" } } }));
  });
});

describe("Autonomy page (R.11, live Figma 3157:107429)", () => {
  it("shows an existing path Ask rule as blocked and offers the supported choices", async () => {
    const saved = profile(3, { actionOverrides: { "edit_path:site/**": { rule: "ask" } } });
    const view = client(async () => ({ ok: true, profile: saved }));
    vi.mocked(view.profile).mockResolvedValueOnce(saved);
    render(<RabbitProfileView client={view} rabbitId={saved.rabbitId} onBack={() => undefined} />);

    fireEvent.click(await screen.findByRole("button", { name: "Autonomy and overrides" }));
    expect(screen.getByRole("combobox", { name: "Edit files in site/" }).textContent).toContain("Blocked until file approvals are supported");
  });

  it("shows a newer path rule after a conflict without replacing it", async () => {
    const saved = profile(3, { actionOverrides: { "edit_path:site/**": { rule: "allow" } } });
    const changed = profile(4, { actionOverrides: { "edit_path:site/**": { rule: "deny" } } });
    const view = client(async () => ({ ok: true, profile: saved }));
    vi.mocked(view.profile).mockResolvedValueOnce(saved);
    const setAutonomy = vi.fn(async () => ({ ok: false as const, conflict: changed }));
    (view as unknown as { setAutonomy: typeof setAutonomy }).setAutonomy = setAutonomy;
    render(<RabbitProfileView client={view} rabbitId={saved.rabbitId} onBack={() => undefined} />);

    fireEvent.click(await screen.findByRole("button", { name: "Autonomy and overrides" }));
    await chooseOption("Edit files in site/", "Same as level");
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "That changed somewhere else first. Check it and try again.");
    expect(setAutonomy).toHaveBeenCalledOnce();
    expect(screen.getByRole("combobox", { name: "Edit files in site/" }).textContent).toContain("Never");
  });

  it("keeps a path rule when the inherited autonomy changed before clearing it", async () => {
    const actionOverrides = { "edit_path:site/**": { rule: "deny" as const } };
    const saved = profile(3, { autonomy: "ask_all", actionOverrides });
    const changed = profile(4, { autonomy: "full", actionOverrides });
    const view = client(async () => ({ ok: true, profile: saved }));
    vi.mocked(view.profile).mockResolvedValueOnce(saved);
    const setAutonomy = vi.fn(async () => ({ ok: false as const, conflict: changed }));
    Object.assign(view, { setAutonomy });
    render(<RabbitProfileView client={view} rabbitId={saved.rabbitId} onBack={() => undefined} />);

    fireEvent.click(await screen.findByRole("button", { name: "Autonomy and overrides" }));
    await chooseOption("Edit files in site/", "Same as level");

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "That changed somewhere else first. Check it and try again.");
    expect(setAutonomy).toHaveBeenCalledOnce();
    expect(screen.getByRole("combobox", { name: "Edit files in site/" }).textContent).toContain("Never");
  });

  it("keeps a queued edit from overwriting the path rule loaded by an earlier conflict", async () => {
    const saved = profile(3, { actionOverrides: { "edit_path:site/**": { rule: "ask" } } });
    const changed = profile(4, { actionOverrides: { "edit_path:site/**": { rule: "deny" } } });
    const first = Promise.withResolvers<RabbitMutation>();
    const view = client(async () => ({ ok: true, profile: saved }));
    vi.mocked(view.profile).mockResolvedValueOnce(saved);
    const setAutonomy = vi.fn(async () => ({ ok: true as const, profile: changed }) as RabbitMutation)
      .mockImplementationOnce(() => first.promise);
    Object.assign(view, { setAutonomy });
    render(<RabbitProfileView client={view} rabbitId={saved.rabbitId} onBack={() => undefined} />);

    fireEvent.click(await screen.findByRole("button", { name: "Autonomy and overrides" }));
    await chooseOption("Edit files in site/", "Same as level");
    await chooseOption("Edit files in site/", "Act and report");
    expect(setAutonomy).toHaveBeenCalledOnce();
    await act(async () => { first.resolve({ ok: false, conflict: changed }); });

    expect(setAutonomy).toHaveBeenCalledOnce();
    expect(screen.getByRole("combobox", { name: "Edit files in site/" }).textContent).toContain("Never");
  });

  it("asks for review before clearing a rule after another window removes an overlapping file rule", async () => {
    const broadRule = { "edit_path:site/**": { rule: "deny" as const } };
    const saved = profile(3, { autonomy: "act_report", actionOverrides: { ...broadRule, "edit_path:site/private/**": { rule: "deny" } } });
    const changed = profile(4, { autonomy: "act_report", actionOverrides: broadRule });
    const view = client(async () => ({ ok: true, profile: saved }));
    vi.mocked(view.profile).mockResolvedValueOnce(saved);
    const setAutonomy = vi.fn(async () => ({ ok: false as const, conflict: changed }));
    Object.assign(view, { setAutonomy });
    render(<RabbitProfileView client={view} rabbitId={saved.rabbitId} onBack={() => undefined} />);

    fireEvent.click(await screen.findByRole("button", { name: "Autonomy and overrides" }));
    await chooseOption("Edit files in site/", "Same as level");

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "That changed somewhere else first. Check it and try again.");
    expect(setAutonomy).toHaveBeenCalledOnce();
    expect(screen.getByRole("combobox", { name: "Edit files in site/" }).textContent).toContain("Never");
  });

  it("shows saved path overrides and removes one without changing other rules", async () => {
    const saved = profile(3, { actionOverrides: { "edit_path:site/**": { rule: "deny" }, merge_pr: { rule: "ask" } } });
    const updated = profile(4, { actionOverrides: { merge_pr: { rule: "ask" } } });
    const view = client(async () => ({ ok: true, profile: updated }));
    view.profile = async () => saved;
    const setAutonomy = vi.fn(async () => ({ ok: true as const, profile: updated }));
    (view as unknown as { setAutonomy: typeof setAutonomy }).setAutonomy = setAutonomy;
    render(<RabbitProfileView client={view} rabbitId={saved.rabbitId} onBack={() => undefined} />);

    fireEvent.click(await screen.findByRole("button", { name: "Autonomy and overrides" }));
    expect(screen.getByRole("combobox", { name: "Edit files in site/" }).textContent).toContain("Never");
    await chooseOption("Edit files in site/", "Same as level");

    expect(setAutonomy).toHaveBeenCalledWith(saved.rabbitId, {
      baseRevision: 3, autonomy: saved.autonomy, overrides: { merge_pr: { rule: "ask" } },
    });
    expect(screen.queryByRole("combobox", { name: "Edit files in site/" })).toBeNull();
  });

  it("opens from the read-only profile, fills the dots up to the level, saves an override, and goes back", async () => {
    const view = client(async () => ({ ok: true, profile: profile(4) }));
    const setAutonomy = vi.fn(async () => ({ ok: true as const, profile: profile(4, { actionOverrides: { merge_pr: { rule: "ask" } } }) }));
    (view as unknown as { setAutonomy: typeof setAutonomy }).setAutonomy = setAutonomy;
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "Autonomy and overrides" }));
    expect(screen.getByRole("heading", { name: "Pixel’s autonomy" })).toBeTruthy();
    const levels = screen.getAllByRole("radio");
    // act_report is the third level: three dots on, the fourth off.
    expect(levels.map((level) => Boolean(level.querySelector("[data-on]")))).toEqual([true, true, true, false]);
    expect(screen.getByRole("heading", { name: "Per-action overrides" })).toBeTruthy();
    await chooseOption("Merge a PR", "Ask before");
    await act(async () => { await Promise.resolve(); });
    expect(setAutonomy).toHaveBeenCalledWith("bot_0123456789abcdef", expect.objectContaining({ overrides: { merge_pr: { rule: "ask" } } }));
    fireEvent.click(screen.getByRole("button", { name: "Back to profile" }));
    expect(await screen.findByRole("tab", { name: "Profile" })).toBeTruthy();
  });
});

describe("AutonomyControl (R.11)", () => {
  it("sets the level and a merge override through the human-only route", async () => {
    const view = client(async () => ({ ok: true, profile: profile(4) }));
    const setAutonomy = vi.fn(async () => ({ ok: true as const, profile: profile(4, { autonomy: "act_report", actionOverrides: { merge_pr: { rule: "ask" } } }) }));
    (view as unknown as { setAutonomy: typeof setAutonomy }).setAutonomy = setAutonomy;
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    await openEditor();
    await screen.findByRole("combobox", { name: "Merge a PR" });
    await chooseOption("Merge a PR", "Ask before");
    await act(async () => { await Promise.resolve(); });
    expect(setAutonomy).toHaveBeenCalledWith("bot_0123456789abcdef", { baseRevision: 3, autonomy: "act_report", overrides: { merge_pr: { rule: "ask" } } });
    expect(await screen.findByText(/Act and report/, { selector: "[role=radio][aria-checked=true]" })).toBeTruthy();
  });
});

describe("quick changes and failed saves (round 2)", () => {
  it("keeps both of two quick override changes", async () => {
    const view = client(async () => ({ ok: true, profile: profile(4) }));
    let current = profile(3);
    const setAutonomy = vi.fn(async (_id: string, input: { baseRevision: number; overrides: RabbitProfile["actionOverrides"]; autonomy: RabbitProfile["autonomy"] }) => {
      current = profile(current.revision + 1, { autonomy: input.autonomy, actionOverrides: input.overrides });
      return { ok: true as const, profile: current };
    });
    (view as unknown as { setAutonomy: typeof setAutonomy }).setAutonomy = setAutonomy;
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    await openEditor();
    await screen.findByRole("combobox", { name: "Merge a PR" });
    await chooseOption("Merge a PR", "Ask before");
    await chooseOption("Push to main", "Ask before");
    await act(async () => { await vi.runAllTimersAsync(); });
    expect(setAutonomy.mock.calls.at(-1)![1].overrides).toEqual({ merge_pr: { rule: "ask" }, push_main: { rule: "ask" } });
  });

  it("does not retry a failed save on its own, and Retry sends it again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const view = client(async () => { throw new Error("offline"); });
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    await openEditor();
    fireEvent.change(await screen.findByRole("slider", { name: "Careful to Bold" }), { target: { value: "90" } });
    await act(async () => { await vi.advanceTimersByTimeAsync(PROFILE_SAVE_DEBOUNCE_MS * 6); });
    expect(view.update).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(PROFILE_SAVE_DEBOUNCE_MS + 10); });
    expect(view.update).toHaveBeenCalledTimes(2);
  });
});

describe("memory edits (round 4)", () => {
  it("keeps the typed memory and says why when the save fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const view = client(async () => ({ ok: true, profile: profile(4) }));
    const item = { itemId: "mem_0123456789abcdef", kind: "fact", content: "Prefers Tuesday releases", source: "chat", confirmed: true, pinned: false, revision: 1, updatedAt: at };
    Object.assign(view, { memory: { list: vi.fn(async () => [item]), edit: vi.fn(async () => { throw new Error("offline"); }), pin: vi.fn() } });
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    await screen.findByText("Prefers Tuesday releases");
    await openEditor();
    fireEvent.click(within(screen.getByRole("region", { name: "Memories" })).getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Edit memory" }), { target: { value: "Prefers Wednesday releases" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
    expect((screen.getByRole("textbox", { name: "Edit memory" }) as HTMLInputElement).value).toBe("Prefers Wednesday releases");
    expect(screen.getByText("That didn't save. Your text is still here.")).toBeTruthy();
  });
});

describe("The rabbit (Codex P1)", () => {
  it("offers no Pause, personality or autonomy controls it could not honour", async () => {
    const view = client(async () => ({ ok: true, profile: profile(4) }));
    (view as unknown as { profile: () => Promise<RabbitProfile> }).profile = vi.fn(async () => profile(3, { isMatrixRabbit: true, rabbitId: "bot_matrixrabbit", name: "The rabbit" }));
    render(<RabbitProfileView client={view} rabbitId="bot_matrixrabbit" onBack={() => undefined} />);
    expect(await screen.findByText(/Its personality and autonomy are built in/)).toBeTruthy();
    // Edit for the rabbit opens nothing it could not honour either.
    await openEditor();
    expect(screen.getByText(/Its personality and autonomy are built in/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
    expect(screen.queryByRole("slider", { name: "Careful to Bold" })).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "Autonomy level" })).toBeNull();
  });

  it("hides Work for The rabbit while other rabbits show the section", async () => {
    const view = client(async () => ({ ok: true, profile: profile(4) }));
    vi.mocked(view.profile).mockResolvedValueOnce(profile(3, { isMatrixRabbit: true, rabbitId: "bot_matrixrabbit", name: "The rabbit" }));
    const builtIn = render(<RabbitProfileView client={view} rabbitId="bot_matrixrabbit" onBack={() => undefined} />);
    await screen.findByRole("heading", { name: "The rabbit they/them" });
    await openEditor();
    expect(screen.queryByRole("region", { name: "Work" })).toBeNull();
    builtIn.unmount();
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    await openEditor();
    expect(await screen.findByRole("region", { name: "Work" })).toBeTruthy();
  });
});

describe("Simple mode and Activity (R.12, 3d.3)", () => {
  it("shows two behaviour sliders, the needs and, behind Advanced, the compiled instructions", async () => {
    render(<RabbitProfileView client={client(async () => ({ ok: true, profile: profile(4) }))} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    fireEvent.click(await screen.findByRole("tab", { name: "Simple" }));
    expect(screen.getAllByRole("slider").map((slider) => slider.getAttribute("aria-label"))).toEqual(["Careful to Bold", "Asks first to Just does it"]);
    expect(screen.queryByLabelText("Compiled instructions")).toBeNull();
    const details = screen.getByText("Advanced").closest("details")!;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    expect((await screen.findByLabelText("Compiled instructions")).textContent).toContain("You are Pixel");
  });

  it("lists runs with how long they took and their trigger", async () => {
    render(<RabbitProfileView client={client(async () => ({ ok: true, profile: profile(4) }))} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    fireEvent.click(await screen.findByRole("tab", { name: "Activity" }));
    const row = await screen.findByRole("row", { name: /Schedule/ });
    expect(row.textContent).toContain("1m 5s");
    expect(row.textContent).toContain("Done");
    // 3d.3: the newest run's steps sit beside the table without taking focus from the tabs.
    const detail = await screen.findByRole("region", { name: "Run details" });
    expect(detail.contains(document.activeElement)).toBe(false);
  });

  it("names the real run computer and shows that local runs pause when it sleeps", async () => {
    const view = client(async () => ({ ok: true, profile: profile(4) }));
    vi.mocked(view.profile).mockResolvedValueOnce(profile(3, {
      home: { computerId: "laptop", label: "Studio Laptop", kind: "local", dedicated: false },
    }));
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);

    fireEvent.click(await screen.findByRole("tab", { name: "Activity" }));
    expect(screen.getByText("Runs on Studio Laptop")).toBeTruthy();
    expect(screen.getByText("Pauses when this computer sleeps")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();
  });

  it("opens a run from the keyboard to show its tool steps and approve the whole action it shows (FR-19, Codex r5 P1-6, r6 P0/P1-5/P2-2)", async () => {
    const view = client(async () => ({ ok: true, profile: profile(4) }));
    const waiting = { taskId: "task_detail001", startedAt: at, tookMs: 1200, trigger: "chat" as const, status: "waiting_person" as const, pendingApproval: true };
    const longPreview = `Email every attendee: ${Array.from({ length: 30 }, (_, index) => `guest${index}@example.com`).join(", ")}`;
    let approved = false;
    const approve = vi.fn(async () => { approved = true; });
    const steps = [{ capability: "integration.describe" as const, effect: "read" as const, phase: "observed_complete" as const, at },
      { capability: "github.developer" as const, effect: "write" as const, phase: "prepared" as const, at }];
    const runDetail = vi.fn(async () => ({
      run: { ...waiting, pendingApproval: !approved }, truncated: false, steps,
      approval: approved ? null : { interactionId: "in_detail00001", chatId: "chat_rundetail1", baseRevision: 2,
        review: { tool: "integration.call", account: { service: "google_calendar", label: "Work" }, audience: "direct", preview: longPreview } },
    }));
    const activity = vi.fn(async () => ({ runs: [{ ...waiting, pendingApproval: !approved }], nextCursor: null }));
    Object.assign(view, { activity, runDetail, approve });
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    fireEvent.click(await screen.findByRole("tab", { name: "Activity" }));
    const open = await screen.findByRole("button", { name: /Open run/ });
    open.focus();
    fireEvent.click(open);
    const detail = await screen.findByRole("region", { name: "Run details" });
    // Focus moves into the details, so a keyboard user does not tab through the table to reach them.
    await waitFor(() => expect(detail.contains(document.activeElement)).toBe(true));
    expect(runDetail).toHaveBeenCalledWith("bot_0123456789abcdef", "task_detail001", expect.anything());
    expect(within(detail).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      expect.stringContaining("Read integration details"), expect.stringContaining("GitHub"),
    ]);
    // Everything the approval authorizes is on screen before Approve: the whole preview, the account and who sees it.
    expect(within(detail).getByText(longPreview)).toBeTruthy();
    expect(detail.textContent).toContain("Work");
    fireEvent.click(within(detail).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(approve).toHaveBeenCalledWith({ chatId: "chat_rundetail1", interactionId: "in_detail00001", baseRevision: 2 }));
    // After the decision, the detail and the table stop asking for it.
    await waitFor(() => expect(within(detail).queryByText("Waiting for your approval")).toBeNull());
    await waitFor(() => expect(screen.getByRole("row", { name: /Waiting on you/ }).textContent).not.toContain("Needs your approval"));
    // Escape returns the keyboard to the run's row.
    fireEvent.keyDown(detail, { key: "Escape" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Open run/ }));
  });

  it("sends an action too large to show to its chat instead of offering Approve (Codex r6 P0)", async () => {
    const view = client(async () => ({ ok: true, profile: profile(4) }));
    const run = { taskId: "task_detail002", startedAt: at, tookMs: 10, trigger: "chat" as const, status: "waiting_person" as const, pendingApproval: true };
    Object.assign(view, {
      activity: vi.fn(async () => ({ runs: [run], nextCursor: null })),
      runDetail: vi.fn(async () => ({ run, truncated: false, steps: [], approval: { interactionId: "in_detail00002", chatId: "chat_rundetail2", baseRevision: 1, review: null } })),
      approve: vi.fn(async () => undefined),
    });
    const onOpenChat = vi.fn();
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} onOpenChat={onOpenChat} />);
    fireEvent.click(await screen.findByRole("tab", { name: "Activity" }));
    fireEvent.click(await screen.findByRole("button", { name: /Open run/ }));
    const detail = await screen.findByRole("region", { name: "Run details" });
    await within(detail).findByText("Waiting for your approval");
    expect(within(detail).queryByRole("button", { name: "Approve" })).toBeNull();
    fireEvent.click(within(detail).getByRole("button", { name: "Review in its chat" }));
    expect(onOpenChat).toHaveBeenCalledWith("chat_rundetail2");
  });
});

describe("Needs you (R.10)", () => {
  it("approves in one click and reloads the meters only after the server confirms", async () => {
    const view = client(async () => ({ ok: true, profile: profile(4) }));
    const item = { itemId: "in_needsyou001", need: "permissions" as const, title: "Approve before it continues", cause: "Merge PR #42 into main",
      fix: { kind: "approve" as const, chatId: "chat_needsyou01", interactionId: "in_needsyou001", baseRevision: 1,
        review: { tool: "integration.call", account: null, audience: "direct", preview: "Merge PR #42 into main" } }, since: at };
    let pending = [item];
    let release!: () => void;
    const approve = vi.fn(() => new Promise<void>((resolve) => { release = () => { pending = []; resolve(); }; }));
    Object.assign(view, { needsYou: vi.fn(async () => pending), approve });
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "Grant once" }));
    expect(approve).toHaveBeenCalledWith({ chatId: "chat_needsyou01", interactionId: "in_needsyou001", baseRevision: 1 });
    const loadsBefore = (view.profile as ReturnType<typeof vi.fn>).mock.calls.length;
    expect(screen.getByRole("button", { name: "Approving…" })).toBeTruthy();
    await act(async () => { release(); });
    expect((view.profile as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(loadsBefore);
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole("heading", { name: /needs you/i })).toBeNull();
  });

  it("shows the whole action before one-click Approve, and sends one without a review to its chat (Codex r6 P0)", async () => {
    const view = client(async () => ({ ok: true, profile: profile(4) }));
    const longPreview = `Email every attendee: ${Array.from({ length: 30 }, (_, index) => `guest${index}@example.com`).join(", ")}`;
    Object.assign(view, {
      needsYou: vi.fn(async () => [
        { itemId: "in_needsyou010", need: "permissions" as const, title: "Approve before it continues", cause: `${longPreview.slice(0, 199)}…`,
          fix: { kind: "approve" as const, chatId: "chat_needsyou01", interactionId: "in_needsyou010", baseRevision: 1,
            review: { tool: "integration.call", account: { service: "google_calendar", label: "Work" }, audience: "direct", preview: longPreview } }, since: at },
        { itemId: "in_needsyou011", need: "permissions" as const, title: "Approve before it continues", cause: "Turn on a routine",
          fix: { kind: "approve" as const, chatId: "chat_needsyou02", interactionId: "in_needsyou011", baseRevision: 1 }, since: at },
      ]),
      approve: vi.fn(async () => undefined),
    });
    const onOpenChat = vi.fn();
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} onOpenChat={onOpenChat} />);
    expect(await screen.findByText(longPreview)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Grant once" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Review in its chat" }));
    expect(onOpenChat).toHaveBeenCalledWith("chat_needsyou02");
  });

  it("offers the item's one fix in its chat for anything that needs a conversation", async () => {
    const view = client(async () => ({ ok: true, profile: profile(4) }));
    Object.assign(view, { needsYou: vi.fn(async () => [{ itemId: "task_ny000002", need: "budget" as const, title: "Out of budget for today", cause: "It reached its daily budget.",
      fix: { kind: "raise_budget" as const, chatId: "chat_needsyou01" }, since: at }]) });
    const onOpenChat = vi.fn();
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} onOpenChat={onOpenChat} />);
    fireEvent.click(await screen.findByRole("button", { name: "Raise budget" }));
    expect(onOpenChat).toHaveBeenCalledWith("chat_needsyou01");
  });

  it("does not promise inbox, Slack or phone delivery that no producer sends yet", async () => {
    const view = client(async () => ({ ok: true, profile: profile(4) }));
    Object.assign(view, { needsYou: vi.fn(async () => [{ itemId: "task_ny000003", need: "budget" as const, title: "Out of budget for today", cause: "It reached its daily budget.",
      fix: { kind: "raise_budget" as const, chatId: "chat_needsyou01" }, since: at }]) });
    render(<RabbitProfileView client={view} rabbitId="bot_0123456789abcdef" onBack={() => undefined} />);
    const heading = await screen.findByRole("heading", { name: "Pixel needs you" });
    const card = heading.closest("section");
    expect(card?.textContent).not.toMatch(/inbox|Slack|phone/i);
  });
});
