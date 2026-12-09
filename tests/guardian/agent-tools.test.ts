import { afterEach, describe, expect, it, vi } from "vitest";
import { createGuardianToolHandlers, type GuardianToolUser } from "../../packages/guardian/src/agent/tools.js";

const NOW = new Date("2026-12-03T12:00:00.000Z");

function userOf(clerkUserId: string, handle: string | null): GuardianToolUser {
  return {
    clerkUserId,
    handle,
    journey: { phase: "provisioning" },
    phaseEnteredAt: "2026-12-03T11:00:00.000Z",
    stalledSince: "2026-12-03T11:20:00.000Z",
    muted: false,
    messagesToday: 0,
    firstChatOkAt: null,
    windowEndsAt: "2026-12-10T11:00:00.000Z",
  };
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

afterEach(() => vi.restoreAllMocks());

describe("guardian agent tools", () => {
  it("journey_snapshot returns the summary already in hand as wrapped data, without a network call", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const tools = createGuardianToolHandlers(userOf("user_A1", "alice"), { fetchImpl, now: () => NOW });
    const text = await tools.journeySnapshot();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(text).toContain("UNTRUSTED_DATA");
    expect(text).toContain("\"phase\":\"provisioning\"");
    expect(text).toContain("user_A1");
  });

  it("refuses to build tools for an invalid user id", () => {
    expect(() => createGuardianToolHandlers(userOf("user_A\" OR true", "alice"), {})).toThrow();
  });

  it("returns unavailable for every external tool when its config is unset", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const tools = createGuardianToolHandlers(userOf("user_A1", "alice"), { fetchImpl });
    expect(await tools.posthogEvents(10)).toBe("unavailable");
    expect(await tools.cloudLogs(30)).toBe("unavailable");
    expect(await tools.lokiLogs(30)).toBe("unavailable");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("cloud_logs filters on the construction user only, with a timestamp bound, timeout and no redirects", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({
      entries: [{
        timestamp: "2026-12-03T11:59:00Z",
        severity: "ERROR",
        jsonPayload: { event: "provision_failed", errorName: "TimeoutError", errorCode: "vps_boot", message: "x".repeat(900), secret: "sk-should-not-appear" },
      }],
    }));
    const toolsA = createGuardianToolHandlers(userOf("user_A1", "alice"), {
      fetchImpl, now: () => NOW,
      cloudLogging: { projectId: "matrix-prod", getAccessToken: async () => "token-1" },
    });
    const text = await toolsA.cloudLogs(500);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://logging.googleapis.com/v2/entries:list");
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect((init?.headers as Record<string, string>).authorization).toBe("Bearer token-1");
    const body = JSON.parse(String(init?.body));
    expect(body.resourceNames).toEqual(["projects/matrix-prod"]);
    expect(body.filter).toContain('jsonPayload.clerkUserId="user_A1"');
    // minutes is clamped to 120.
    expect(body.filter).toContain('timestamp>="2026-12-03T10:00:00.000Z"');
    expect(body.pageSize).toBeLessThanOrEqual(50);
    expect(text).toContain("provision_failed");
    expect(text).toContain("TimeoutError");
    expect(text).not.toContain("sk-should-not-appear");
    expect(text).not.toContain("x".repeat(301));
  });

  it("a tool built for user A cannot reach user B: the selector is fixed at construction", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({ entries: [], results: [], data: { result: [] } }));
    const sources = {
      fetchImpl, now: () => NOW,
      cloudLogging: { projectId: "matrix-prod", getAccessToken: async () => "t" },
      posthog: { host: "eu.posthog.com", apiKey: "phx_key", projectId: "123" },
      loki: { url: "https://loki.example" },
    };
    const toolsA = createGuardianToolHandlers(userOf("user_A1", "alice"), sources);
    // Extra arguments a model might try to smuggle are not part of the API.
    await (toolsA.cloudLogs as (minutes: number, extra?: unknown) => Promise<string>)(30, { clerkUserId: "user_B2" });
    await (toolsA.posthogEvents as (limit: number, extra?: unknown) => Promise<string>)(10, { distinctId: "user_B2" });
    await (toolsA.lokiLogs as (minutes: number, extra?: unknown) => Promise<string>)(30, { handle: "bob" });
    const sent = fetchImpl.mock.calls.map(([url, init]) => `${String(url)} ${String(init?.body ?? "")}`).join("\n");
    expect(sent).toContain("user_A1");
    expect(sent).toContain("alice");
    expect(sent).not.toContain("user_B2");
    expect(sent).not.toContain("bob");
  });

  it("posthog_events sends a parameterised HogQL query capped at 50 rows and selects fields only", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({
      columns: ["timestamp", "event", "errorName", "errorCode", "phase"],
      results: [["2026-12-03T11:58:00Z", "$exception", "TypeError", null, "provisioning"]],
    }));
    const tools = createGuardianToolHandlers(userOf("user_A1", "alice"), {
      fetchImpl, now: () => NOW, posthog: { host: "eu.posthog.com", apiKey: "phx_key", projectId: "123" },
    });
    const text = await tools.posthogEvents(999);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://eu.posthog.com/api/projects/123/query/");
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const body = JSON.parse(String(init?.body));
    expect(body.query.kind).toBe("HogQLQuery");
    expect(body.query.query).not.toContain("user_A1");
    expect(body.query.query).toMatch(/ LIMIT 50$/);
    expect(body.query.values).toEqual({ distinctId: "user_A1" });
    expect(text).toContain("TypeError");
  });

  it("loki_logs builds the selector from the validated handle and caps the window at 60 minutes", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({
      data: { result: [{ values: [["1764763140000000000", JSON.stringify({ level: "error", event: "gateway_crash", errorName: "Exit", msg: "m".repeat(500), token: "secret-token" })], ["1764763141000000000", "plain " + "y".repeat(400)]] }] },
    }));
    const tools = createGuardianToolHandlers(userOf("user_A1", "alice"), {
      fetchImpl, now: () => NOW, loki: { url: "https://loki.example/", user: "u", password: "p" },
    });
    const text = await tools.lokiLogs(500);
    const url = new URL(String(fetchImpl.mock.calls[0]![0]));
    const init = fetchImpl.mock.calls[0]![1];
    expect(url.origin + url.pathname).toBe("https://loki.example/loki/api/v1/query_range");
    expect(url.searchParams.get("query")).toBe('{handle="alice"}');
    expect(url.searchParams.get("start")).toBe(String(BigInt(NOW.getTime() - 60 * 60_000) * 1_000_000n));
    expect((init?.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from("u:p").toString("base64")}`);
    expect(init?.redirect).toBe("error");
    expect(text).toContain("gateway_crash");
    expect(text).not.toContain("secret-token");
    expect(text).not.toContain("y".repeat(301));
  });

  it("log tools pass no free text to the model: only identifier-shaped fields survive", async () => {
    // Yuhan review (#4016): raw log content must not reach the model, or it can
    // be echoed into the Slack diagnosis.
    const leak = "owner jane@example.com key sk-live-abcdef123456 at /home/matrix/home/secret.txt";
    const fetchImpl = vi.fn<typeof fetch>(async (input) => String(input).includes("logging.googleapis.com")
      ? jsonResponse({
        entries: [
          { timestamp: "2026-12-03T11:59:00Z", severity: "ERROR", jsonPayload: { event: "provision_failed", errorName: "TimeoutError", errorCode: "vps_boot", message: leak } },
          { timestamp: "2026-12-03T11:58:00Z", severity: "ERROR", textPayload: leak },
          { timestamp: "2026-12-03T11:57:00Z", severity: "ERROR", jsonPayload: { event: leak, errorName: "Bad name with spaces", errorCode: "jane@example.com" } },
        ],
      })
      : jsonResponse({
        data: { result: [{ values: [
          ["1764763140000000000", JSON.stringify({ level: "error", event: "gateway_crash", errorName: "Exit", msg: leak })],
          ["1764763141000000000", leak],
        ] }] },
      }));
    const tools = createGuardianToolHandlers(userOf("user_A1", "alice"), {
      fetchImpl, now: () => NOW,
      cloudLogging: { projectId: "matrix-prod", getAccessToken: async () => "t" },
      loki: { url: "https://loki.example" },
    });
    const output = `${await tools.cloudLogs(30)}\n${await tools.lokiLogs(30)}`;
    for (const fragment of ["jane@example.com", "sk-live", "/home/matrix", "secret.txt", "Bad name", "owner"]) {
      expect(output).not.toContain(fragment);
    }
    expect(output).not.toContain("\"message\"");
    expect(output).toContain("provision_failed");
    expect(output).toContain("TimeoutError");
    expect(output).toContain("vps_boot");
    expect(output).toContain("gateway_crash");
  });

  it("loki_logs is unavailable when the user has no valid handle", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const noHandle = createGuardianToolHandlers(userOf("user_A1", null), { fetchImpl, loki: { url: "https://loki.example" } });
    expect(await noHandle.lokiLogs(10)).toBe("unavailable");
    const badHandle = createGuardianToolHandlers(userOf("user_A1", "a\"}|x"), { fetchImpl, loki: { url: "https://loki.example" } });
    expect(await badHandle.lokiLogs(10)).toBe("unavailable");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("caps tool output at 50 lines and returns unavailable on upstream failure without the error text", async () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ timestamp: `2026-12-03T11:${String(i % 60).padStart(2, "0")}:00Z`, severity: "INFO", jsonPayload: { event: `e${i}` } }));
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse({ entries: many }));
    const tools = createGuardianToolHandlers(userOf("user_A1", "alice"), {
      fetchImpl, now: () => NOW, cloudLogging: { projectId: "matrix-prod", getAccessToken: async () => "t" },
    });
    const text = await tools.cloudLogs(10);
    expect(text.split("\n").filter(line => line.startsWith("{")).length).toBe(50);

    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failing = createGuardianToolHandlers(userOf("user_A1", "alice"), {
      fetchImpl: vi.fn<typeof fetch>(async () => new Response("internal postgres detail", { status: 500 })),
      cloudLogging: { projectId: "matrix-prod", getAccessToken: async () => "t" },
    });
    expect(await failing.cloudLogs(10)).toBe("unavailable");
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain("postgres detail");
  });
});

describe("toolSourcesFromConfig", () => {
  it("enables only the sources whose configuration is complete", async () => {
    const { toolSourcesFromConfig } = await import("../../packages/guardian/src/agent/sources.js");
    expect(toolSourcesFromConfig({ posthogAppHost: "eu.posthog.com" })).toEqual({});
    const getAccessToken = async () => "t";
    const sources = toolSourcesFromConfig({
      posthogAppHost: "eu.posthog.com", posthogPersonalApiKey: "phx", posthogProjectId: "1",
      gcpProjectId: "matrix-prod", loki: { url: "https://loki.example" },
    }, { getAccessToken });
    expect(sources.posthog).toEqual({ host: "eu.posthog.com", apiKey: "phx", projectId: "1" });
    expect(sources.cloudLogging).toEqual({ projectId: "matrix-prod", getAccessToken });
    expect(sources.loki).toEqual({ url: "https://loki.example" });
    expect(toolSourcesFromConfig({ posthogAppHost: "eu.posthog.com", posthogPersonalApiKey: "phx" }).posthog).toBeUndefined();
  });

  it("cloud_logs answers unavailable, without a request, when the credentials file is missing", async () => {
    // The ops compose sets GOOGLE_APPLICATION_CREDENTIALS even when the operator mounted no key.
    vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", "/nonexistent/guardian-gcp/credentials.json");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const { toolSourcesFromConfig } = await import("../../packages/guardian/src/agent/sources.js");
      const fetchImpl = vi.fn<typeof fetch>();
      const sources = toolSourcesFromConfig({ posthogAppHost: "eu.posthog.com", gcpProjectId: "matrix-prod" }, { fetchImpl });
      const tools = createGuardianToolHandlers(userOf("user_A1", "alice"), sources);
      expect(await tools.cloudLogs(10)).toBe("unavailable");
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(JSON.stringify(consoleError.mock.calls)).not.toContain("/nonexistent");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
