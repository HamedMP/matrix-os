import { expect, it, vi } from "vitest";
import { createSharedWhiteboardQuery } from "../../shell/src/lib/whiteboard-shared-query";

const scopeId = "242c2b1e-b774-4105-a644-cc03a16aa7fa";
const boardId = "913059bc-26ec-4879-a13d-c59b34af0595";
const otherId = "7241dadf-ece7-48c4-a333-60cb372fd4af";
const path = `/api/collaboration/scopes/${scopeId}/whiteboard`;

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
