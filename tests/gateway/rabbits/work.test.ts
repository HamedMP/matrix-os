import { afterEach, describe, expect, it } from "vitest";
import { sql } from "kysely";
import {
  HatchCommitResponseSchema, HatchDraftResponseSchema, MATRIX_RABBIT_ID, RabbitConflictBodySchema,
  RabbitListResponseSchema, RabbitProfileResponseSchema,
} from "../../../packages/contracts/src/rabbits/index.js";
import { createRabbitHarness, OWNER } from "./support.js";

type Harness = Awaited<ReturnType<typeof createRabbitHarness>>;
type RequestOptions = Parameters<Harness["request"]>[1];
let harness: Harness | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; });

function send(h: Harness, method: string, path: string, body: unknown, options?: RequestOptions) {
  const headers = new Headers(options?.headers);
  headers.set("content-type", "application/json");
  return h.request(path, { ...options, method, body: JSON.stringify(body), headers });
}
const getProfile = async (h: Harness, rabbitId: string) =>
  RabbitProfileResponseSchema.parse(await (await h.request(`/api/rabbits/${rabbitId}/profile`)).json()).profile;
const getPage = async (h: Harness, params = "") => {
  const response = await h.request(`/api/rabbits${params}`);
  expect(response.status).toBe(200);
  return RabbitListResponseSchema.parse(await response.json());
};

const role = "Support lead";
const workIdentity = { email: "pixel@example.com", slack: "@pixel" };

describe("rabbit work profiles", () => {
  it("saves and clears work fields under the profile revision check", async () => {
    harness = await createRabbitHarness();
    const { id } = await harness.createAgent(OWNER, "Pixel", 1);
    const { revision } = await getProfile(harness, id);
    const path = `/api/rabbits/${id}`;
    const save = await send(harness, "PATCH", path, { baseRevision: revision, role: ` ${role} `, workIdentity });
    expect(save.status).toBe(200);
    const { profile } = RabbitProfileResponseSchema.parse(await save.json());
    expect(profile).toMatchObject({ role, workIdentity, employee: false, revision: revision + 1 });
    const conflicting = await send(harness, "PATCH", path, { baseRevision: revision, role: null, workIdentity: null });
    expect(conflicting.status).toBe(409);
    expect(RabbitConflictBodySchema.parse(await conflicting.json()).current)
      .toMatchObject({ role, workIdentity, employee: false, revision: profile.revision });
    const clear = await send(harness, "PATCH", path, { baseRevision: profile.revision, role: null, workIdentity: null });
    expect(clear.status).toBe(200);
    expect(await getProfile(harness, id)).toMatchObject({ role: null, workIdentity: null, employee: false, revision: revision + 2 });
  });

  it("allows a write token to set a role and requires an owner session for work identity", async () => {
    harness = await createRabbitHarness();
    const { id } = await harness.createAgent(OWNER, "Pixel", 1);
    const { revision } = await getProfile(harness, id);
    const path = `/api/rabbits/${id}`;
    const token = { scopes: "rabbits.write" };
    const setRole = await send(harness, "PATCH", path, { baseRevision: revision, role }, token);
    expect(setRole.status).toBe(200);
    for (const [options, identity] of [
      [token, workIdentity],
      [token, null],
      [{ headers: { "x-test-source": "configured-container" } }, workIdentity],
    ] as const) {
      const response = await send(harness, "PATCH", path, { baseRevision: revision + 1, workIdentity: identity }, options);
      expect(response.status).toBe(403);
    }
    expect(await getProfile(harness, id)).toMatchObject({ role, workIdentity: null, employee: false, revision: revision + 1 });
  });

  it("forbids work edits on The rabbit", async () => {
    harness = await createRabbitHarness();
    const { revision } = await getProfile(harness, MATRIX_RABBIT_ID);
    for (const update of [{ role }, { workIdentity }]) {
      const response = await send(harness, "PATCH", `/api/rabbits/${MATRIX_RABBIT_ID}`, { baseRevision: revision, ...update });
      expect(response.status).toBe(403);
    }
    expect(await getProfile(harness, MATRIX_RABBIT_ID))
      .toMatchObject({ role: null, workIdentity: null, employee: false, revision });
  });

  it("filters both employee states before taking each keyset page", async () => {
    harness = await createRabbitHarness();
    for (const [index, name] of ["Pixel", "Scout", "Bean", "Coco", "Bolt"].entries()) {
      await harness.createAgent(OWNER, name, index);
    }
    expect(await getPage(harness, "?employee=true&limit=1")).toMatchObject({ rabbits: [], nextCursor: null });
    const gallery = await getPage(harness);
    const [, first, second, third, fourth, fifth] = gallery.rabbits;
    await sql`UPDATE rabbit_profiles SET home_computer_id = 'matrix-work', home_dedicated = true
      WHERE owner_id = ${OWNER} AND rabbit_id IN (${first!.rabbitId}, ${third!.rabbitId})`.execute(harness.db);
    for (const [rabbit, fields] of [
      [first, { role, workIdentity: { email: workIdentity.email } }],
      [second, { role, workIdentity: {} }],
      [third, { role, workIdentity: { slack: workIdentity.slack } }],
      [fourth, { workIdentity }],
      [fifth, { role }],
    ] as const) {
      expect((await send(harness, "PATCH", `/api/rabbits/${rabbit!.rabbitId}`, {
        baseRevision: rabbit!.revision, ...fields,
      })).status).toBe(200);
    }
    const employees = await getPage(harness, "?employee=true&limit=1");
    expect(employees.rabbits).toMatchObject([{ rabbitId: first!.rabbitId, role, employee: true }]);
    expect(employees.nextCursor).toBeTruthy();
    const nextEmployee = await getPage(harness, `?employee=true&limit=1&cursor=${employees.nextCursor}`);
    expect(nextEmployee.rabbits).toMatchObject([{ rabbitId: third!.rabbitId, role, employee: true }]);
    expect(nextEmployee.nextCursor).toBeNull();
    const others = await getPage(harness, "?employee=false&limit=2");
    expect(others.rabbits).toMatchObject([
      { rabbitId: MATRIX_RABBIT_ID, employee: false }, { rabbitId: second!.rabbitId, employee: false },
    ]);
    expect(others.nextCursor).toBeTruthy();
    const nextOthers = await getPage(harness, `?employee=false&limit=2&cursor=${others.nextCursor}`);
    expect(nextOthers.rabbits).toMatchObject([
      { rabbitId: fourth!.rabbitId, employee: false }, { rabbitId: fifth!.rabbitId, employee: false },
    ]);
    expect(nextOthers.nextCursor).toBeNull();
    const operation = await send(harness, "POST", "/api/v1/rabbits.list", { employee: true, default: false }, { scopes: "rabbits.read" });
    expect(operation.status).toBe(200);
    expect(RabbitListResponseSchema.parse(await operation.json()).rabbits.map(({ rabbitId }) => rabbitId))
      .toEqual([first!.rabbitId, third!.rabbitId]);
    const builtIn = await send(harness, "POST", "/api/v1/rabbits.list", { employee: false, default: true }, { scopes: "rabbits.read" });
    expect(builtIn.status).toBe(200);
    expect(RabbitListResponseSchema.parse(await builtIn.json()).rabbits.map(({ rabbitId }) => rabbitId)).toEqual([MATRIX_RABBIT_ID]);
  });
});

describe("rabbit work fields in Hatch", () => {
  it("keeps a shared home when the draft has a dedicated marker without a computer ID", async () => {
    harness = await createRabbitHarness();
    const draftResponse = await send(harness, "POST", "/api/rabbits/drafts", {
      clientRequestId: "req_shared_draft",
      payload: { purpose: "Help with customer requests", homeDedicated: true },
    });
    expect(draftResponse.status).toBe(201);
    const { draft } = HatchDraftResponseSchema.parse(await draftResponse.json());
    const hatch = await send(harness, "POST", `/api/rabbits/drafts/${draft.draftId}/hatch`, {
      baseRevision: draft.revision, clientRequestId: "req_shared_hatch", confirmSettings: true,
    });
    expect(hatch.status).toBe(201);
    const { rabbitId } = HatchCommitResponseSchema.parse(await hatch.json());
    expect((await getProfile(harness, rabbitId)).home).toMatchObject({ computerId: null, dedicated: false });
  });

  it.each([
    ["owner session", undefined, workIdentity],
    ["scoped token", { scopes: "rabbits.write" }, null],
    ["configured identity", { headers: { "x-test-source": "configured-container" } }, null],
  ] as const)("applies the Hatch work fields permitted for %s", async (_caller, options, expectedIdentity) => {
    harness = await createRabbitHarness();
    const draftResponse = await send(harness, "POST", "/api/rabbits/drafts", {
      clientRequestId: "req_work_draft",
      payload: { purpose: "Help with customer requests", role, workIdentity, homeComputerId: "matrix-pixel", homeDedicated: true },
    }, options);
    expect(draftResponse.status).toBe(201);
    const { draft } = HatchDraftResponseSchema.parse(await draftResponse.json());
    const path = `/api/rabbits/drafts/${draft.draftId}/hatch`;
    const body = { baseRevision: draft.revision, clientRequestId: "req_work_hatch" };
    const response = await send(harness, "POST", path, { ...body, ...(expectedIdentity && { confirmSettings: true }) }, options);
    expect(response.status).toBe(201);
    const { rabbitId } = HatchCommitResponseSchema.parse(await response.json());
    const replay = await send(harness, "POST", path, body);
    expect(replay.status).toBe(200);
    expect(HatchCommitResponseSchema.parse(await replay.json())).toMatchObject({ rabbitId, operation: "replayed" });
    expect(await getProfile(harness, rabbitId)).toMatchObject({
      role, workIdentity: expectedIdentity, employee: expectedIdentity !== null,
      home: { computerId: "matrix-pixel", dedicated: true },
    });
  });
});
