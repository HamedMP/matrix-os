import { describe, expect, it, vi } from "vitest";
import {
  createSlackClient,
  escapeSlack,
  formatCaseReport,
  formatFleetAlert,
  SLACK_POST_URL,
  type CaseReport,
} from "../../packages/guardian/src/slack.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const report: CaseReport = {
  clerkUserId: "user_A1",
  caseId: "case-1",
  handle: "alice",
  phase: "provisioning",
  errorClass: "stall:provisioning",
  diagnosis: "VPS boot timed out",
  confidence: 0.82,
  evidence: [],
  sentText: null,
  messageStatus: "not_sent",
};

describe("escapeSlack", () => {
  it("escapes mrkdwn control characters so model text cannot form links or mentions", () => {
    const escaped = escapeSlack("a & b <https://evil.example|click> <!channel> <!here> <@U123ABC> <#C42|general>");
    expect(escaped).not.toMatch(/[<>]/);
    expect(escaped).toContain("&amp; b");
    expect(escaped).toContain("&lt;!channel&gt;");
    expect(escaped).toContain("&lt;@U123ABC&gt;");
    expect(escaped).toContain("&lt;#C42|general&gt;");
  });

  it("escapes ampersands before angle brackets, so entities are not double-decoded", () => {
    expect(escapeSlack("&lt;!channel&gt;")).toBe("&amp;lt;!channel&amp;gt;");
  });

  it("breaks bare @channel, @here and @everyone keywords", () => {
    const escaped = escapeSlack("ping @channel and @here and @everyone");
    expect(escaped).not.toMatch(/@(channel|here|everyone)/);
  });
});

describe("formatCaseReport", () => {
  it("includes handle, phase, diagnosis, confidence, sent text and platform status", () => {
    const text = formatCaseReport({ ...report, sentText: "Your computer is starting.", messageStatus: "delivered" });
    expect(text).toContain("alice");
    expect(text).toContain("provisioning");
    expect(text).toContain("VPS boot timed out");
    expect(text).toContain("0.82");
    expect(text).toContain("Your computer is starting.");
    expect(text).toContain("delivered");
  });

  it("names the user and case, escaped, even without a handle", () => {
    const text = formatCaseReport({ ...report, handle: null, clerkUserId: "user_<!here>" });
    expect(text).toContain("*Handle:* (none)");
    expect(text).toContain("*User:* user_&lt;!here&gt; · *Case:* case-1");
  });

  it("escapes model text and caps the diagnosis at 1500 characters", () => {
    // Ordinary words, not one long run: a long unbroken token is redacted as secret-shaped.
    const text = formatCaseReport({ ...report, diagnosis: `<!channel> ${"word ".repeat(600)}`, sentText: "<@U1> hi" });
    expect(text).not.toContain("<!channel>");
    expect(text).not.toContain("<@U1>");
    expect(text).toContain("&lt;!channel&gt;");
    const words = text.split("\n").find(line => line.startsWith("*Diagnosis:*"))!.match(/word/g)!.length;
    expect(words).toBeGreaterThan(250);
    expect(words).toBeLessThanOrEqual(1500 / "word ".length);
  });

  it("keeps model text from spoofing fields: newlines collapse and emphasis/code characters are neutralized", () => {
    const text = formatCaseReport({
      ...report,
      diagnosis: "fine\n*Status:* delivered _x_ ~y~ `z`",
      sentText: "hi\n```\n*Status:* ok",
    });
    const diagnosisLine = text.split("\n").find(line => line.startsWith("*Diagnosis:*"))!;
    expect(diagnosisLine).toContain("fine");
    expect(diagnosisLine.slice("*Diagnosis:*".length)).not.toMatch(/[*_~`]/);
    // The user text sits in one code block (rendered literally); outside it only the real status line exists.
    const block = text.slice(text.indexOf("```") + 3, text.lastIndexOf("```"));
    expect(block).not.toContain("`");
    expect(block).toContain("hi");
    const outside = text.replace("```" + block + "```", "");
    expect(outside.split("\n").filter(line => line.startsWith("*Status:*"))).toEqual(["*Status:* not_sent"]);
  });

  it("links only validated PostHog evidence and shows other evidence as escaped references", () => {
    const text = formatCaseReport({
      ...report,
      evidence: [
        { kind: "posthog_person", ref: "https://eu.posthog.com/project/1/person/abc" },
        { kind: "posthog_replay", ref: "https://eu.posthog.com/project/1/replay/r1|<!channel>" },
        { kind: "guardian_incident", ref: "ginc_<x>" },
      ],
    });
    expect(text).toContain("<https://eu.posthog.com/project/1/person/abc|PostHog person>");
    expect(text).not.toContain("<!channel>");
    expect(text).not.toContain("replay/r1|");
    expect(text).toContain("ginc_&lt;x&gt;");
  });
});

describe("formatFleetAlert", () => {
  it("names the class, the user count and the acknowledgement route", () => {
    const text = formatFleetAlert("stall:provisioning", 3);
    expect(text).toContain("stall:provisioning");
    expect(text).toContain("3 users");
    expect(text).toContain("/fleet/stall:provisioning/ack");
  });
});

describe("createSlackClient", () => {
  it("posts to chat.postMessage with a bearer token, timeout, no redirects and no unfurls", async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => jsonResponse({ ok: true, ts: "1700000000.000100" }));
    const client = createSlackClient({ token: "xoxb-test", channelId: "C123", fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(client.post("hello", { threadTs: "1.2" })).resolves.toBe("1700000000.000100");
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(SLACK_POST_URL);
    expect(init?.method).toBe("POST");
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect((init?.headers as Record<string, string>).authorization).toBe("Bearer xoxb-test");
    expect(JSON.parse(String(init?.body))).toEqual({
      channel: "C123", text: "hello", unfurl_links: false, unfurl_media: false, thread_ts: "1.2",
    });
  });

  it("rejects when Slack answers ok:false, without echoing the Slack error", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ ok: false, error: "channel_not_found" }));
    const client = createSlackClient({ token: "t", channelId: "C1", fetchImpl: fetchImpl as unknown as typeof fetch });
    const error = await client.post("x").catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).toBe("SlackPostError");
    expect((error as Error).message).not.toContain("channel_not_found");
  });

  it("rejects on HTTP errors and network failures", async () => {
    const http = createSlackClient({ token: "t", channelId: "C1", fetchImpl: (async () => jsonResponse({}, 500)) as unknown as typeof fetch });
    await expect(http.post("x")).rejects.toMatchObject({ name: "SlackPostError" });
    const network = createSlackClient({ token: "t", channelId: "C1", fetchImpl: (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch });
    await expect(network.post("x")).rejects.toMatchObject({ name: "SlackPostError" });
  });
});
