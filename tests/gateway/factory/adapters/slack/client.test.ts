import { describe, expect, it, vi } from "vitest";
import { createPlatformFactorySlackClient } from "../../../../../packages/gateway/src/factory/adapters/slack/client.js";
import { slackTextToPlain } from "../../../../../packages/gateway/src/factory/adapters/slack/payload.js";
import { formatSlackMessage } from "../../../../../packages/gateway/src/factory/adapters/slack/format.js";
import { endlessResponse } from "../stream-fixture.js";

function client(respond: () => Response | Promise<Response>) {
  const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => respond());
  return {
    fetchImpl,
    slack: createPlatformFactorySlackClient({
      platformUrl: "https://platform.test", runtimeToken: "runtime-token", machineId: "mach_main", slot: "primary",
      fetchImpl: fetchImpl as unknown as typeof fetch, log: () => undefined,
    }),
  };
}
const input = { clientMessageId: "msg.msg_000001", channel: "C0FACTORY1", threadTs: "1712345678.000100", text: "Ada: on it" };
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });

describe("platform factory Slack client", () => {
  it("posts with the runtime headers, a timeout and no redirects", async () => {
    const { slack, fetchImpl } = client(() => json({ ts: "1712345699.000100", duplicate: false }));
    expect(await slack.post(input)).toEqual({ kind: "posted", ts: "1712345699.000100", duplicate: false });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("https://platform.test/internal/factory/slack/post");
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
    expect(init!.signal).toBeInstanceOf(AbortSignal);
    expect(init!.headers).toMatchObject({ authorization: "Bearer runtime-token", "x-matrix-machine-id": "mach_main", "x-matrix-runtime-slot": "primary" });
    expect(JSON.parse(String(init!.body))).toEqual(input);
  });

  it("maps platform answers to outbox outcomes", async () => {
    const cases: Array<[Response, unknown]> = [
      [json({ error: { code: "rate_limited" } }, 429, { "retry-after": "17" }), { kind: "rate_limited", retryAfterSeconds: 17 }],
      [json({ error: { code: "rate_limited" } }, 429), { kind: "rate_limited", retryAfterSeconds: 60 }],
      [json({ error: { code: "slack_unavailable" }, delivery: "uncertain" }, 409), { kind: "uncertain" }],
      [json({ error: { code: "invalid_request" } }, 409), { kind: "rejected", status: 409 }],
      [json({ error: { code: "slack_unavailable" } }, 503), { kind: "retry" }],
      [json({ error: { code: "forbidden" } }, 403), { kind: "rejected", status: 403 }],
      [json({ unexpected: true }), { kind: "uncertain" }],
    ];
    for (const [response, expected] of cases) expect(await client(() => response).slack.post(input)).toEqual(expected);
  });

  it("retries after a network failure because the platform dedupes the client message id", async () => {
    const { slack } = client(() => { throw new TypeError("fetch failed"); });
    expect(await slack.post(input)).toEqual({ kind: "retry" });
    expect(await slack.react({ channel: "C0FACTORY1", ts: "1712345678.000100", emoji: "eyes" })).toBe(false);
  });

  // Fault detected: an oversized platform answer was buffered whole before the 16 KiB cap applied.
  it("stops reading an oversized answer at its cap and treats the post as uncertain", async () => {
    const { response, stats } = endlessResponse();
    expect(await client(() => response).slack.post(input)).toEqual({ kind: "uncertain" });
    expect(stats.cancelled).toBe(true);
    expect(stats.pulledBytes).toBeLessThanOrEqual(64 * 1024);
  });

  it("refuses to start without its configuration", () => {
    expect(() => createPlatformFactorySlackClient({ platformUrl: "", runtimeToken: "t", machineId: "m", slot: "s" })).toThrow();
  });
});

describe("Slack text", () => {
  it("strips the leading bot mention and decodes Slack entities once", () => {
    expect(slackTextToPlain("<@U0BOT00001> /stop", "U0BOT00001")).toBe("/stop");
    expect(slackTextToPlain("<@U0BOT00001|matrix>: fix &lt;Toggle&gt; &amp;amp; ship", "U0BOT00001")).toBe("fix <Toggle> &amp; ship");
    expect(slackTextToPlain("see <https://x.test/a|the doc> and <https://x.test/b> cc <@U0LIN00001>", "U0BOT00001"))
      .toBe("see the doc (https://x.test/a) and https://x.test/b cc @U0LIN00001");
  });

  it("formats factory messages and mirrored messages with fixed labels", () => {
    expect(formatSlackMessage({ author: "employee:emp_ada000001", author_name: "Ada", channel: "control_tower", body: "done" })).toBe("Ada: done");
    expect(formatSlackMessage({ author: "factory:matrix-os", author_name: null, channel: "control_tower", body: "Run started" })).toBe("Factory: Run started");
    expect(formatSlackMessage({ author: "user:user_nima", author_name: "Nima", channel: "github", body: "nit" })).toBe("[Nima via GitHub] nit");
  });
});
