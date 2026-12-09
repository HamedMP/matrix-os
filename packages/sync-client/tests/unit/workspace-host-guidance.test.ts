import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchWorkspaceHostGuidance } from "../../src/cli/workspace-host-guidance.js";

const platform = "https://studio.example";
const slot = "owned-0123abcd";
const path = `/vm/alice/~runtime/${slot}/`;
const host = { name: "Lab computer", machineId: "13563823-f778-4b25-a362-126cf8b45da6", runtimeSlot: slot, path };

afterEach(() => vi.unstubAllGlobals());

describe("host-free CLI guidance", () => {
  it("uses the owner discovery GET before offering the setup page", async () => {
    const fetcher = vi.fn(async () => Response.json({ host: null, setupUrl: "/connect?host=1" }));
    vi.stubGlobal("fetch", fetcher);
    expect(await fetchWorkspaceHostGuidance(platform, "session")).toMatchObject({ guidance: { url: platform + "/connect?host=1" } });
    expect(fetcher).toHaveBeenCalledWith(platform + "/api/auth/workspace-host", expect.objectContaining({
      headers: expect.objectContaining({ Authorization: "Bearer session" }),
    }));
  });

  it.each(["online", "offline"])("keeps the elected slot and runtime path when %s", async (status) => {
    vi.stubGlobal("fetch", async () => Response.json({ host: { ...host, status }, setupUrl: "/connect?host=1" }));
    expect(await fetchWorkspaceHostGuidance(platform, "session")).toMatchObject({ guidance: { url: platform + path, runtimeSlot: slot, status, message: expect.stringContaining(host.name) } });
  });

  it("explains that an offline computer can be woken when older discovery omits its name", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ host: { runtimeSlot: slot, path, status: "offline" } }));
    const result = await fetchWorkspaceHostGuidance(platform, "session");
    expect(result).toMatchObject({ guidance: { url: platform + path, message: expect.stringContaining("offline") } });
  });

  it.each([
    { response: () => new Response(null, { status: 404 }), error: "workspace_host_disabled" },
    { response: () => new Response(null, { status: 503 }), error: "workspace_host_unavailable" },
    { response: () => new Response(null, { status: 401 }), error: "auth_expired" },
    { error: "workspace_host_unavailable", response: () => Response.json({ host: null, setupUrl: "//other.example/" }) },
    { error: "workspace_host_unavailable", response: () => Response.json({ host: { ...host, status: "online", path: "/vm/alice/~runtime/primary/" } }) },
  ])("omits unavailable or invalid discovery guidance", async ({ response, error }) => {
    vi.stubGlobal("fetch", response);
    expect(await fetchWorkspaceHostGuidance(platform, "session")).toEqual({ error });
  });
});
