// Outcome: Web's inline create row (slice 1d, Figma 99.2) makes a folder through the existing POST /api/projects/mkdir
// and starts a terminal in a folder through the existing ensure + tabs routes. Faults detected: the wrong route or
// body (parent dropped, home sent as ""), no timeout or abort, a raw server answer or a non-canonical folder reaching
// the row, the terminal starting anywhere but the folder (or in a project workspace).
import { describe, expect, it, vi } from "vitest";
import { createWebFolder } from "../../shell/src/lib/web-new-project";
import { createFolderTerminal } from "../../shell/src/lib/web-project-terminal";

const WS = `tws_${"a".repeat(32)}`;
const TAB = `tt_${"b".repeat(32)}`;

function gateway(handler: (url: string, body: Record<string, unknown> | undefined) => Response) {
  const calls: Array<{ url: string; method: string; body: Record<string, unknown> | undefined; signal: AbortSignal | null | undefined }> = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ url: url.replace("http://gw", ""), method: init?.method ?? "GET", body, signal: init?.signal });
    return handler(url, body);
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe("createWebFolder", () => {
  it("posts mkdir with the name, the parent and the request id, and returns the canonical folder", async () => {
    const { calls, fetchImpl } = gateway(() => Response.json({ path: "code/pantry-ai" }, { status: 201 }));
    const abort = new AbortController();
    expect(await createWebFolder({ name: "pantry-ai", parent: "code", requestId: "req_folder_1" }, abort.signal, { gatewayUrl: "http://gw", fetchImpl })).toEqual({ ok: true, folder: "code/pantry-ai" });
    expect(calls).toEqual([{ url: "/api/projects/mkdir", method: "POST", body: { name: "pantry-ai", parent: "code", clientRequestId: "req_folder_1" }, signal: expect.any(AbortSignal) }]);
    abort.abort();
    expect(calls[0]!.signal!.aborted).toBe(true);
  });

  it("home omits the parent (the route's default ~/projects); refusals return the route's code; odd answers fail closed", async () => {
    const answers = [
      Response.json({ path: "projects/x" }, { status: 201 }),
      Response.json({ error: { code: "folder_conflict", message: "EEXIST /home/matrix/home/code/x" } }, { status: 409 }),
      Response.json({ path: "/etc" }, { status: 201 }),
    ];
    const { calls, fetchImpl } = gateway(() => answers.shift()!);
    const signal = new AbortController().signal;
    expect(await createWebFolder({ name: "x", parent: "", requestId: "req_folder_2" }, signal, { gatewayUrl: "http://gw", fetchImpl })).toEqual({ ok: true, folder: "projects/x" });
    expect(calls[0]!.body).toEqual({ name: "x", clientRequestId: "req_folder_2" });
    expect(await createWebFolder({ name: "x", parent: "code", requestId: "req_folder_3" }, signal, { gatewayUrl: "http://gw", fetchImpl })).toEqual({ ok: false, code: "folder_conflict" });
    expect(await createWebFolder({ name: "x", parent: "code", requestId: "req_folder_4" }, signal, { gatewayUrl: "http://gw", fetchImpl })).toEqual({ ok: false, code: null });
    const offline = gateway(() => { throw new TypeError("network"); });
    expect(await createWebFolder({ name: "x", parent: "code", requestId: "req_folder_5" }, signal, { gatewayUrl: "http://gw", fetchImpl: offline.fetchImpl })).toEqual({ ok: false, code: "offline" });
  });
});

describe("createFolderTerminal", () => {
  it("starts a tab in the main workspace in that folder, named as typed or after the folder", async () => {
    const { calls, fetchImpl } = gateway((url) => (url.endsWith("/ensure") ? Response.json({ workspace: { id: WS, tabs: [{ name: "kiki" }] } }) : Response.json({ tab: { id: TAB } })));
    expect(await createFolderTerminal({ folder: "code/kiki", name: "" }, { gatewayUrl: "http://gw", fetchImpl })).toBe(`${WS}:${TAB}`);
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual(["POST /api/terminal/workspaces/ensure", `POST /api/terminal/workspaces/${WS}/tabs`]);
    expect(calls[0]!.body).toEqual({});
    expect(calls[1]!.body).toMatchObject({ cwd: "code/kiki" });
    expect(calls[1]!.body!.name).not.toBe("kiki");
    await createFolderTerminal({ folder: "code/kiki", name: "deploy" }, { gatewayUrl: "http://gw", fetchImpl });
    expect(calls[3]!.body).toEqual({ name: "deploy", cwd: "code/kiki" });
  });

  it("an unsafe folder or a failed step gives null", async () => {
    const { fetchImpl } = gateway(() => new Response(null, { status: 500 }));
    expect(await createFolderTerminal({ folder: "../etc", name: "" }, { gatewayUrl: "http://gw", fetchImpl })).toBeNull();
    expect(await createFolderTerminal({ folder: "code", name: "" }, { gatewayUrl: "http://gw", fetchImpl })).toBeNull();
  });
});
