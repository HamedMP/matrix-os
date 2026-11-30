import { expect, it, vi } from "vitest";
import { createCollaborationDirectClient } from "../../packages/ui/src/collaboration/direct-client";
import { createSharedWhiteboardQuery } from "../../shell/src/lib/whiteboard-shared-query";
import { CLIENT_ORIGIN, PLATFORM, fakeDirectWorld, scopeId } from "../helpers/collaboration-direct-world";

const boardId = "913059bc-26ec-4879-a13d-c59b34af0595";
const otherId = "7241dadf-ece7-48c4-a333-60cb372fd4af";
const path = `/api/collaboration/scopes/${scopeId}/whiteboard`;

it("receives an owner-home revision conflict through the signed client and Whiteboard bridge", async () => {
  const world = fakeDirectWorld();
  const fetchImpl: typeof fetch = async (input, init) => {
    const response = await world.fetchImpl(input, init);
    if (response.status !== 404 || typeof input !== "string") return response;
    const { pathname } = new URL(input);
    if (pathname === path && init?.method === "GET") {
      return Response.json({ id: boardId, name: "Planning", doc: { version: 2 }, revision: "r1", canEdit: true });
    }
    if (pathname === `${path}/edits` && init?.method === "POST") {
      const { input: edit } = JSON.parse(String(init.body));
      return edit.revision === otherId
        ? Response.json({ code: "conflict", error: "Collaboration state changed" }, { status: 409 })
        : Response.json({ code: "invalid_request", error: "Invalid edit" }, { status: 413 });
    }
    return response;
  };
  const direct = createCollaborationDirectClient({
    platformBaseUrl: PLATFORM,
    fetchImpl,
    clientOrigin: CLIENT_ORIGIN,
    now: world.now,
    getHeaders: async () => ({ Authorization: "Bearer actor-token" }),
  });
  const query = createSharedWhiteboardQuery(scopeId, direct);
  const signal = new AbortController().signal;
  await query({ action: "findOne", table: "scenes", id: boardId }, signal);
  await expect(query({ action: "saveWhiteboardScene", input: { id: boardId, revision: otherId } }, signal))
    .resolves.toEqual({ ok: false });
  await expect(query({ action: "saveWhiteboardScene", input: { id: boardId, revision: boardId } }, signal))
    .rejects.toMatchObject({ code: "invalid_request" });
});

it("lets the shared iframe read one board and never forward owner database actions", async () => {
  const direct = { request: vi.fn().mockResolvedValueOnce({ id: boardId, name: "Planning", doc: { version: 2 }, revision: "r1", canEdit: false })
    .mockResolvedValueOnce({ dataUrl: "data:image/png;base64,AA==" }) };
  const query = createSharedWhiteboardQuery(scopeId, direct);
  const signal = new AbortController().signal;
  await expect(query({ action: "findOne", table: "scenes", id: boardId }, signal)).resolves.toMatchObject({
    id: boardId, revision: { token: "r1" }, canEdit: false,
  });
  await expect(query({ action: "find", table: "assets", filter: { board_id: boardId, file_id: { $in: ["diagram"] } } }, signal))
    .resolves.toEqual([{ file_id: "diagram", data_url: "data:image/png;base64,AA==" }]);
  await expect(query({ action: "find", table: "assets", filter: { board_id: otherId, file_id: { $in: ["diagram"] } } }, signal)).rejects.toThrow();
  await expect(query({ action: "delete", table: "scenes", id: boardId }, signal)).rejects.toThrow();
  await expect(query({ action: "saveWhiteboardScene", input: { id: boardId } }, signal)).rejects.toThrow();
  expect(direct.request.mock.calls.map((args) => args.slice(0, 3))).toEqual([
    [scopeId, "GET", path], [scopeId, "GET", `${path}/assets/diagram?revision=r1`],
  ]);
});

it("stops a staged edit when its whole-operation deadline expires", async () => {
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  const actions: string[] = [];
  const direct = { request: vi.fn(async (_scope, method, _path, value, _conditions, signal: AbortSignal) => {
    if (method === "GET") return { id: boardId, name: "Planning", doc: { version: 2 }, revision: "r1", canEdit: true };
    actions.push(value.action);
    if (value.action === "part") deadline.abort();
    signal.throwIfAborted();
    return { ok: true, received: 0 };
  }) };
  try {
    const query = createSharedWhiteboardQuery(scopeId, direct);
    const signal = new AbortController().signal;
    await query({ action: "findOne", table: "scenes", id: boardId }, signal);
    await expect(query({ action: "saveWhiteboardScene", input: { id: boardId, revision: otherId, text: "z".repeat(110_000) } }, signal)).rejects.toThrow();
    expect(actions).toEqual(["begin", "part"]);
  } finally {
    timeout.mockRestore();
  }
});
