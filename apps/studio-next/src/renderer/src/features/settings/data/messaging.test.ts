import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/platform/client", () => ({ currentBearer: async () => "token" }));

const { channelLine, fetchRabbitStatus, normalizePhone, slackLine } = await import("./messaging");

const status = (state: "linked" | "not_linked" | "linking" | "confirm", maskedHandle: string | null = null) => ({
  channel: "telegram" as const, state, maskedHandle, pendingLinkId: null, expiresAt: null, region: "everywhere" as const, checkedAt: "2026-12-10T09:00:00.000Z",
});

afterEach(() => vi.unstubAllGlobals());

describe("Messaging settings", () => {
  it("reads a channel the server hasn't set up (503) as off, not as an error", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "misconfigured" }), { status: 503 }));
    await expect(fetchRabbitStatus("telegram")).resolves.toBeNull();
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "boom" }), { status: 500 }));
    await expect(fetchRabbitStatus("telegram")).rejects.toThrow();
  });

  it("writes the Figma line for each link state", () => {
    expect(channelLine("telegram", { state: "ready", status: status("linked", "@hamed") })).toBe("Connected as @hamed");
    expect(channelLine("whatsapp", { state: "ready", status: { ...status("not_linked"), channel: "whatsapp", region: "eea_only" } })).toBe("Link with a one-time code");
    expect(channelLine("telegram", { state: "ready", status: status("confirm", "@someone") })).toContain("Confirm it's you");
    expect(channelLine("telegram", { state: "off" })).toBe("Not set up on this server");
  });

  it("accepts international numbers only and counts active Slack workspaces", () => {
    expect(normalizePhone("+49 (151) 234-5678")).toBe("491512345678");
    expect(normalizePhone("0151 2345678")).toBeNull();
    const workspace = { teamId: "TABC", teamName: null, state: "active" as const, installedAt: null, linkedPeople: 1, checkedAt: "2026-12-10T09:00:00.000Z" };
    expect(slackLine([workspace])).toBe("Connected to one workspace");
    expect(slackLine([{ ...workspace, state: "revoked" }])).toBe("Add Matrix to your team's workspace");
    expect(slackLine(null)).toBe("Not set up on this server");
  });
});
