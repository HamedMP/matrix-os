import { afterEach, describe, expect, it } from "vitest";
import { createMatrixClient } from "@matrix-os/client";
import { MATRIX_RABBIT_ID } from "../../../packages/contracts/src/rabbits/index.js";
import { createRabbitsClient } from "../../../packages/ui/src/rabbits/rabbits-client.js";
import { fetchRabbitSlices, mergeRabbitSlices, type RabbitSlice } from "../../../packages/ui/src/rabbits/use-rabbits.js";
import { createRabbitPublicApiHarness, OWNER } from "../../gateway/rabbits/support.js";

type Harness = Awaited<ReturnType<typeof createRabbitPublicApiHarness>>;
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

/** Transport-level fake for a computer: the real gateway routes, in process. */
function gatewayFetch(h: Harness): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://computer.local");
    return h.request(`${url.pathname}${url.search}`, {
      ...(init?.method ? { method: init.method } : {}), ...(init?.body ? { body: init.body } : {}), ...(init?.headers ? { headers: init.headers } : {}),
      signal: init?.signal ?? null, user: OWNER,
    });
  }) as typeof fetch;
}
const hangingFetch: typeof fetch = ((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
  init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
})) as typeof fetch;

function sdkRabbits(fetcher: typeof fetch, timeoutMs?: number) {
  const matrix = createMatrixClient({ platformUrl: "", gatewayUrl: "http://computer.local", localSlot: "build", auth: { kind: "session" }, fetch: fetcher });
  return createRabbitsClient(matrix.computer("build").rabbits, timeoutMs);
}

describe("work fields through the client", () => {
  it("round-trips draft and profile work fields and sends both employee filters", async () => {
    harness = await createRabbitPublicApiHarness();
    const client = sdkRabbits(gatewayFetch(harness));
    const draft = await client.drafts.create({
      clientRequestId: "req_client_work_draft",
      payload: { name: "Pixel", purpose: "Watch CI", role: "Release lead" },
    });
    const workIdentity = { email: "pixel@example.com", slack: "@pixel" };
    const saved = await client.drafts.update(draft.draftId, {
      baseRevision: draft.revision, payload: { workIdentity, homeDedicated: true },
    });
    expect(saved.payload).toMatchObject({ role: "Release lead", workIdentity, homeDedicated: true });
    const { rabbitId } = await client.drafts.hatch(saved.draftId, {
      baseRevision: saved.revision, clientRequestId: "req_client_work_hatch", confirmSettings: true,
    });
    const profile = await client.profile(rabbitId);
    expect(profile).toMatchObject({ role: "Release lead", workIdentity, employee: true, home: { computerId: null, dedicated: false } });
    expect((await client.list({ employee: true })).rabbits.map((rabbit) => rabbit.rabbitId)).toEqual([rabbitId]);
    expect((await client.list({ employee: false })).rabbits.map((rabbit) => rabbit.rabbitId)).toEqual([MATRIX_RABBIT_ID]);
    await expect(client.update(rabbitId, { baseRevision: profile.revision, role: "Support lead", workIdentity: null }))
      .resolves.toMatchObject({ ok: true, profile: { role: "Support lead", workIdentity: null, employee: false } });
  });
});

describe("revision-checked deletes through the client", () => {
  it("keeps a draft and a card that changed since the caller's revision, and removes them at the current one", async () => {
    harness = await createRabbitPublicApiHarness();
    const client = sdkRabbits(gatewayFetch(harness));
    const draft = await client.drafts.create({ clientRequestId: "req_client_discard" });
    const saved = await client.drafts.update(draft.draftId, { baseRevision: draft.revision, payload: { purpose: "Watch CI" } });
    await expect(client.drafts.discard(draft.draftId, draft.revision)).rejects.toMatchObject({ code: "conflict" });
    expect((await client.drafts.get(draft.draftId)).revision).toBe(saved.revision);
    await client.drafts.discard(draft.draftId, saved.revision);
    await expect(client.drafts.get(draft.draftId)).rejects.toMatchObject({ code: "not_found" });

    const warren = await client.warrens.create({ clientRequestId: "req_client_warren", name: "Release crew" });
    const card = await client.warrens.addCard(warren.warrenId, { title: "Draft notes", column: "up_next" });
    const moved = await client.warrens.moveCard(warren.warrenId, card.cardId, { baseRevision: card.revision, column: "doing" });
    await expect(client.warrens.removeCard(warren.warrenId, card.cardId, card.revision)).rejects.toMatchObject({ code: "conflict" });
    expect((await client.warrens.get(warren.warrenId)).cards.map((entry) => entry.cardId)).toEqual([card.cardId]);
    await client.warrens.removeCard(warren.warrenId, card.cardId, moved.revision);
    expect((await client.warrens.get(warren.warrenId)).cards).toEqual([]);
  });

  it("keeps a warren whose board changed since the caller's revision, and removes it at the current one", async () => {
    harness = await createRabbitPublicApiHarness();
    const client = sdkRabbits(gatewayFetch(harness));
    const warren = await client.warrens.create({ clientRequestId: "req_client_warren_gone", name: "Release crew" });
    const seen = await client.warrens.get(warren.warrenId);
    await client.warrens.addMemory(warren.warrenId, "Ship on Friday");
    await expect(client.warrens.remove(warren.warrenId, seen.revision)).rejects.toMatchObject({ code: "conflict" });
    const latest = await client.warrens.get(warren.warrenId);
    expect(latest.memory.map((entry) => entry.text)).toEqual(["Ship on Friday"]);
    await client.warrens.remove(warren.warrenId, latest.revision);
    await expect(client.warrens.get(warren.warrenId)).rejects.toMatchObject({ code: "not_found" });
    expect(await client.warrens.list()).toEqual([]);
  });
});

describe("template drafts through the client", () => {
  it("finds the unfinished draft for a template, and none for another", async () => {
    harness = await createRabbitPublicApiHarness();
    const client = sdkRabbits(gatewayFetch(harness));
    const draft = await client.drafts.create({ clientRequestId: "req_client_template", source: "template", templateId: "pr-reviewer" });
    expect(draft.templateId).toBe("pr-reviewer");
    await client.drafts.create({ clientRequestId: "req_client_blank" });
    expect((await client.drafts.list()).map((entry) => entry.templateId ?? null).sort()).toEqual([null, "pr-reviewer"].sort());
    expect((await client.drafts.list(undefined, { templateId: "pr-reviewer" })).map((entry) => entry.draftId)).toEqual([draft.draftId]);
    expect(await client.drafts.list(undefined, { templateId: "daily-brief" })).toEqual([]);
  });
});

describe("rabbit gallery fan-out across computers", () => {
  it("follows the cursor so a computer's later rabbits appear", async () => {
    harness = await createRabbitPublicApiHarness();
    for (let index = 0; index < 3; index += 1) await harness.createAgent(OWNER, `Rabbit ${index}`, index + 1);
    const live = sdkRabbits(gatewayFetch(harness));
    // Pages of two, to cross page boundaries with a small fixture.
    const paged = { ...live, list: (query: { cursor?: string } = {}, signal?: AbortSignal) => live.list({ ...query, limit: 2 }, signal) };
    const [slice] = await fetchRabbitSlices([{ id: "main", label: "Main", client: paged }], new Map());
    expect(slice!.rabbits).toHaveLength(4);
  });

  it("parses real gateway output and marks only the unreachable computer", async () => {
    harness = await createRabbitPublicApiHarness();
    await harness.createAgent(OWNER, "Pixel", 1);
    const computers = [
      { id: "main", label: "Main", client: sdkRabbits(gatewayFetch(harness)) },
      { id: "lab", label: "Lab", client: sdkRabbits(hangingFetch, 50) },
    ];
    const slices = await fetchRabbitSlices(computers, new Map());
    expect(slices.map((slice) => [slice.computerId, slice.state, slice.error])).toEqual([["main", "ready", undefined], ["lab", "error", "timeout"]]);
    expect(mergeRabbitSlices(slices).map((rabbit) => rabbit.name)).toEqual(["The rabbit", "Pixel"]);
  });

  it("keeps a computer's earlier rabbits, marked stale, when its next fetch fails", async () => {
    harness = await createRabbitPublicApiHarness();
    await harness.createAgent(OWNER, "Pixel", 1);
    const live = sdkRabbits(gatewayFetch(harness));
    const [first] = await fetchRabbitSlices([{ id: "main", label: "Main", client: live }], new Map());
    const previous = new Map<string, RabbitSlice>([["main", first!]]);
    const [second] = await fetchRabbitSlices([{ id: "main", label: "Main", client: sdkRabbits(hangingFetch, 20) }], previous);
    expect(second).toMatchObject({ state: "ready", stale: true, error: "timeout" });
    expect(second!.rabbits.map((rabbit) => rabbit.rabbitId)[0]).toBe(MATRIX_RABBIT_ID);
  });

  it("surfaces the gateway's flag-off answer as a typed error, not an empty gallery", async () => {
    harness = await createRabbitPublicApiHarness({ env: { MATRIX_FLAGS: "" } });
    const [slice] = await fetchRabbitSlices([{ id: "main", label: "Main", client: sdkRabbits(gatewayFetch(harness)) }], new Map());
    expect(slice).toMatchObject({ state: "error", error: "unavailable", rabbits: [] });
  });

  it("propagates the caller’s abort reason through an in-flight SDK read", async () => {
    const controller = new AbortController();
    const reason = new Error("host closed");
    const read = sdkRabbits(hangingFetch).list({}, controller.signal);
    controller.abort(reason);
    await expect(read).rejects.toBe(reason);
  });

  it("never runs more than 6 computers at once", async () => {
    let inFlight = 0;
    let peak = 0;
    const slow = sdkRabbits(async () => {
      inFlight += 1; peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return Response.json({ ok: true, result: { rabbits: [], nextCursor: null, asOf: new Date().toISOString() } });
    });
    const computers = Array.from({ length: 10 }, (_, index) => ({ id: `c${index}`, label: `C${index}`, client: slow }));
    const slices = await fetchRabbitSlices(computers, new Map());
    expect(slices).toHaveLength(10);
    expect(peak).toBe(6);
  });
});
