// Outcome: Web's "Open folder… › From a Git URL" clones into a new folder through WS-4's POST /api/projects/clone-folder
// and the row shows the new home-relative folder (Hamed 14:4x: projects are folders).
// Faults detected: the old /api/projects/clone used, the row's parent or name dropped, a retry minting a new request id,
// a raw server error or a non-canonical folder reaching the row, a clone attempted on a computer Web can't reach.
import { describe, expect, it, vi } from "vitest";
import { createWebGitUrlMode } from "../../shell/src/lib/web-clone-folder";

const place = { computerId: "computer:primary", parentFolder: "code" };

function gateway(...answers: Response[]) {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
    return answers.shift() ?? new Response(null, { status: 500 });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe("Web From a Git URL", () => {
  it("clones through clone-folder with the row's parent and the repo's folder name, and shows the new folder", async () => {
    const { calls, fetchImpl } = gateway(Response.json({ folder: "code/billing-api" }, { status: 201 }));
    const mode = createWebGitUrlMode({ thisComputerId: "computer:primary", gatewayUrl: "http://gw", fetchImpl });
    expect(await mode.submit("github.com/northwind/Billing-API", place, new AbortController().signal)).toEqual({ ok: true, folder: "code/billing-api" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("http://gw/api/projects/clone-folder");
    expect(calls[0]!.body).toEqual({ url: "https://github.com/northwind/Billing-API", parentFolder: "code", name: "billing-api", clientRequestId: expect.stringMatching(/^req_web_clone_folder_/) });
  });

  it("a retry of unchanged input reuses the request id", async () => {
    const { calls, fetchImpl } = gateway(Response.json({ error: { code: "clone_failed", message: "raw" } }, { status: 502 }), Response.json({ folder: "code/b" }));
    const mode = createWebGitUrlMode({ thisComputerId: "computer:primary", gatewayUrl: "http://gw", fetchImpl });
    expect(await mode.submit("a/b", place, new AbortController().signal)).toEqual({ ok: false, error: "Couldn't clone the repository. Check the link and your GitHub login, then try again." });
    await mode.submit("a/b", place, new AbortController().signal);
    expect(calls[1]!.body.clientRequestId).toBe(calls[0]!.body.clientRequestId);
  });

  it("maps codes to app copy, refuses a non-canonical folder reply, and reports an unreachable gateway plainly", async () => {
    const conflict = gateway(Response.json({ error: "folder_conflict" }, { status: 409 }));
    expect(await createWebGitUrlMode({ thisComputerId: "computer:primary", gatewayUrl: "http://gw", fetchImpl: conflict.fetchImpl }).submit("a/b", place, new AbortController().signal))
      .toEqual({ ok: false, error: "A folder with that name already exists there." });
    const escaping = gateway(Response.json({ folder: "../etc" }, { status: 201 }));
    expect(await createWebGitUrlMode({ thisComputerId: "computer:primary", gatewayUrl: "http://gw", fetchImpl: escaping.fetchImpl }).submit("a/b", place, new AbortController().signal))
      .toEqual({ ok: false, error: "Couldn't clone the repository. Try again." });
    const offline = vi.fn(async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch;
    expect(await createWebGitUrlMode({ thisComputerId: "computer:primary", gatewayUrl: "http://gw", fetchImpl: offline }).submit("a/b", place, new AbortController().signal))
      .toEqual({ ok: false, error: "Couldn't reach your Matrix computer. Check the connection and try again." });
  });

  it("from another computer's row, says clones from the web go on this computer and sends nothing", async () => {
    const { calls, fetchImpl } = gateway();
    const mode = createWebGitUrlMode({ thisComputerId: "computer:primary", thisComputerName: "Main computer", gatewayUrl: "http://gw", fetchImpl });
    expect(await mode.submit("a/b", { computerId: "node:studio-box", parentFolder: "" }, new AbortController().signal))
      .toEqual({ ok: false, error: "From the web, clones go on Main computer for now." });
    expect(calls).toHaveLength(0);
  });
});
