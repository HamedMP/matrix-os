import { desktopLinkWorkspaceId } from "@matrix-os/contracts/desktop-link";
import { describe, expect, it, vi } from "vitest";
import { createMachineClient } from "../../packages/sync-client/src/cli/commands/shell-machine.js";

const GATEWAY = "https://matrix.test";
const DEVICE = "b".repeat(64);
const WORKSPACE = desktopLinkWorkspaceId(DEVICE);
const TAB = "tt_" + "a".repeat(32);
const OTHER_TAB = "tt_" + "c".repeat(32);
const PATH = `/api/desktop-link/machines/${DEVICE}/terminals`;

function desktop(sessions: unknown[], scope = { deviceId: DEVICE, workspaceId: WORKSPACE }, end?: Response) {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (_url, init) => {
    if (init?.method === "GET") return Response.json({ ...scope, sessions });
    return end ?? Response.json({ ok: true });
  });
  return { client: createMachineClient({ gatewayUrl: GATEWAY, token: "fixture", fetch }), fetch };
}

describe("matrix shell machine kill", () => {
  it("ends only the process selected by the current desktop terminal listing", async () => {
    const { client, fetch } = desktop([{ id: "t8", tabId: OTHER_TAB }, { id: "t2", tabId: TAB }]);
    await expect(client.kill(DEVICE, "t2")).resolves.toEqual({ ok: true });
    expect(fetch.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      [GATEWAY + PATH, "GET"],
      [`${GATEWAY}${PATH}/t2/selected?tabId=${TAB}`, "DELETE"],
    ]);
  });

  it.each([
    { name: "missing", sessions: [{ id: "t8", tabId: OTHER_TAB }], code: "not_found" },
    { name: "ambiguous", sessions: [{ id: "t2", tabId: TAB }, { id: "t2", tabId: OTHER_TAB }], code: "invalid_response" },
    { name: "malformed identity", sessions: [{ id: "t2", tabId: "t2" }], code: "invalid_response" },
  ])("does not end a terminal when its identity is $name", async ({ sessions, code }) => {
    const { client, fetch } = desktop(sessions);
    await expect(client.kill(DEVICE, "t2")).rejects.toMatchObject({ code });
    expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(["GET"]);
  });

  it.each([
    { deviceId: "d".repeat(64), workspaceId: WORKSPACE },
    { deviceId: DEVICE, workspaceId: desktopLinkWorkspaceId("d".repeat(64)) },
  ])("does not end a terminal from a mismatched inventory scope", async (scope) => {
    const { client, fetch } = desktop([{ id: "t2", tabId: TAB }], scope);
    await expect(client.kill(DEVICE, "t2")).rejects.toMatchObject({ code: "invalid_response" });
    expect(fetch.mock.calls.map(([, init]) => init?.method)).toEqual(["GET"]);
  });

  it.each([
    { status: 404, code: "not_found" },
    { status: 403, code: "denied" },
  ])("does not reselect after the selected terminal is rejected with $status", async ({ status, code }) => {
    const { client, fetch } = desktop([{ id: "t2", tabId: TAB }], undefined, Response.json({ error: code }, { status }));
    await expect(client.kill(DEVICE, "t2")).rejects.toMatchObject({ code });
    expect(fetch.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      [GATEWAY + PATH, "GET"],
      [`${GATEWAY}${PATH}/t2/selected?tabId=${TAB}`, "DELETE"],
    ]);
  });
});
