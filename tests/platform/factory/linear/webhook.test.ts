import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptSlackToken } from "../../../../packages/platform/src/slack/security.js";
import { openSecret, sealSecret } from "../../../../packages/platform/src/factory/linear/secret-box.js";
import { parseLinearWebhook, verifyLinearSignature } from "../../../../packages/platform/src/factory/linear/webhook.js";
import { loadFactoryLinearConfig } from "../../../../packages/platform/src/factory/linear/config.js";
import { APP_USER, ORG, WEBHOOK_SECRET, commentCreated, sessionCreated, sessionPrompted, sign } from "./fixtures.js";

const NOW = Date.parse("2026-11-29T10:00:00Z");
const now = new Date(NOW);

describe("Linear webhook verification", () => {
  it("accepts the recorded signature and refuses a tampered body or a malformed header", () => {
    const body = JSON.stringify(sessionCreated(NOW));
    expect(verifyLinearSignature({ secret: WEBHOOK_SECRET, signature: sign(body), body })).toBe(true);
    expect(verifyLinearSignature({ secret: WEBHOOK_SECRET, signature: sign(body), body: body.replace("ENG-600", "ENG-601") })).toBe(false);
    expect(verifyLinearSignature({ secret: WEBHOOK_SECRET, signature: undefined, body })).toBe(false);
    expect(verifyLinearSignature({ secret: WEBHOOK_SECRET, signature: "zz", body })).toBe(false);
    expect(verifyLinearSignature({ secret: "other-secret-0123456789", signature: sign(body), body })).toBe(false);
  });

  it("refuses a webhook older than 60 seconds as stale", () => {
    expect(parseLinearWebhook(sessionCreated(NOW - 61_000), { now })).toEqual({ ok: false, reason: "stale" });
    expect(parseLinearWebhook(sessionCreated(NOW - 30_000), { now }).ok).toBe(true);
  });
});

describe("Linear webhook normalization", () => {
  it("reduces a delegation to a bounded session.created event with a stable id", () => {
    const parsed = parseLinearWebhook(sessionCreated(NOW), { now, appUserId: APP_USER });
    expect(parsed).toEqual({
      ok: true,
      event: {
        eventId: "session:sess-0001:created", kind: "session.created", organizationId: ORG,
        payload: {
          sessionId: "sess-0001", commentId: "cmt-0001", activityId: null, body: "@Matrix please take this",
          issue: {
            id: "2b3c4d5e-3333-4a6b-9c8d-7e6f5a4b3c2d", identifier: "ENG-600", title: "Add a dark mode toggle",
            url: "https://linear.app/matrix-os/issue/ENG-600/add-a-dark-mode-toggle", description: "Use the settings toggle.",
          },
          author: { linearUserId: "c1d2e3f4-4444-4a5b-8c9d-0e1f2a3b4c5d", name: "nima", email: "nima@example.com" },
        },
      },
    });
  });

  it("turns a session prompt into a message and Linear's stop signal into /stop", () => {
    const prompt = parseLinearWebhook(sessionPrompted(NOW, "use the existing toggle"), { now });
    expect(prompt.ok && prompt.event).toMatchObject({ kind: "session.prompted", payload: { body: "use the existing toggle", sessionId: "sess-0001" } });
    const stop = parseLinearWebhook(sessionPrompted(NOW, "", "stop"), { now });
    expect(stop.ok && stop.event).toMatchObject({ kind: "session.stop", payload: { body: "/stop" } });
  });

  it("forwards people's comments and drops the factory's own and other bots' comments", () => {
    expect(parseLinearWebhook(commentCreated(NOW, { id: "cmt-1", body: "rename it" }), { now, appUserId: APP_USER }))
      .toMatchObject({ ok: true, event: { eventId: "comment:cmt-1", kind: "comment.created" } });
    expect(parseLinearWebhook(commentCreated(NOW, { id: "cmt-2", body: "Working on it", userId: APP_USER }), { now, appUserId: APP_USER }))
      .toEqual({ ok: false, reason: "ignored" });
    expect(parseLinearWebhook(commentCreated(NOW, { id: "cmt-3", body: "Deployed", botActor: { name: "CI" } }), { now, appUserId: APP_USER }))
      .toEqual({ ok: false, reason: "ignored" });
  });

  it("cuts oversize descriptions and bodies to the relay limits and ignores other event types", () => {
    const big = sessionCreated(NOW);
    (big.agentSession.issue as { description: string }).description = "é".repeat(40_000);
    big.agentSession.comment.body = "x".repeat(20_000);
    const parsed = parseLinearWebhook(big, { now });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(Buffer.byteLength(parsed.event.payload.issue.description, "utf8")).toBeLessThanOrEqual(16 * 1024);
    expect(parsed.event.payload.body.length).toBe(8 * 1024);
    expect(parseLinearWebhook({ type: "Issue", action: "update", organizationId: ORG, webhookTimestamp: NOW }, { now }))
      .toEqual({ ok: false, reason: "ignored" });
    expect(parseLinearWebhook({ type: "Comment", action: "create", organizationId: ORG, webhookTimestamp: NOW, data: {} }, { now }))
      .toEqual({ ok: false, reason: "invalid" });
  });
  it("bounds the JSON-escaped size, so control characters cannot push the relayed message past the relay limit", () => {
    const escaped = sessionCreated(NOW);
    (escaped.agentSession.issue as { description: string }).description = "\u0001".repeat(40_000);
    escaped.agentSession.comment.body = "\u0001".repeat(20_000);
    const parsed = parseLinearWebhook(escaped, { now });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const jsonBytes = (value: string) => Buffer.byteLength(JSON.stringify(value), "utf8") - 2;
    expect(jsonBytes(parsed.event.payload.issue.description)).toBeLessThanOrEqual(16 * 1024);
    expect(jsonBytes(parsed.event.payload.issue.description)).toBeGreaterThan(16 * 1024 - 6);
    expect(jsonBytes(parsed.event.payload.body)).toBeLessThanOrEqual(8 * 1024);
    expect(Buffer.byteLength(JSON.stringify(parsed.event.payload), "utf8")).toBeLessThan(32 * 1024);
  });

  it("never splits a surrogate pair when cutting", () => {
    const emoji = sessionCreated(NOW);
    emoji.agentSession.comment.body = "a" + "\u{1F600}".repeat(4_000);
    const parsed = parseLinearWebhook(emoji, { now });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.event.payload.body.isWellFormed()).toBe(true);
    expect(Buffer.byteLength(parsed.event.payload.body, "utf8")).toBeLessThanOrEqual(8 * 1024);
  });
});

describe("token sealing", () => {
  const key = randomBytes(32).toString("base64");

  it("round-trips, binds the row context, and stays readable by the Slack credential helper", () => {
    const sealed = sealSecret("lin_oauth_token", key, "factory-linear:access:org");
    expect(openSecret(sealed, key, "factory-linear:access:org")).toBe("lin_oauth_token");
    expect(() => openSecret(sealed, key, "factory-linear:access:other")).toThrow("Credentials unavailable");
    const parts = sealed.split(".");
    const tampered = [...parts.slice(0, 3), (parts[3]![0] === "A" ? "B" : "A") + parts[3]!.slice(1)].join(".");
    expect(() => openSecret(tampered, key, "factory-linear:access:org")).toThrow("Credentials unavailable");
    expect(decryptSlackToken(sealed, key, "factory-linear:access:org")).toBe("lin_oauth_token");
  });

  it("loads no config when unset, and refuses a partial one or a bad key", () => {
    expect(loadFactoryLinearConfig({})).toBeNull();
    expect(() => loadFactoryLinearConfig({ MATRIX_FACTORY_LINEAR_CLIENT_ID: "abc12345" })).toThrow(/incomplete/);
    const full = {
      MATRIX_FACTORY_LINEAR_CLIENT_ID: "client12345", MATRIX_FACTORY_LINEAR_CLIENT_SECRET: "s".repeat(32),
      MATRIX_FACTORY_LINEAR_WEBHOOK_SECRET: WEBHOOK_SECRET, MATRIX_FACTORY_LINEAR_TOKEN_ENCRYPTION_KEY: key,
      MATRIX_FACTORY_LINEAR_PUBLIC_BASE_URL: "https://app.matrix-os.com/",
    };
    expect(loadFactoryLinearConfig(full)?.clientId).toBe("client12345");
    expect(() => loadFactoryLinearConfig({ ...full, MATRIX_FACTORY_LINEAR_TOKEN_ENCRYPTION_KEY: "short" })).toThrow();
    expect(() => loadFactoryLinearConfig({ ...full, MATRIX_FACTORY_LINEAR_PUBLIC_BASE_URL: "http://app.matrix-os.com/" })).toThrow();
  });

  // Fault: the deploy must set a non-secret public URL for Linear, or the OAuth redirect points at the API host.
  it("derives the public origin from the platform's app origin when no override is set", () => {
    const secrets = {
      MATRIX_FACTORY_LINEAR_CLIENT_ID: "client12345", MATRIX_FACTORY_LINEAR_CLIENT_SECRET: "s".repeat(32),
      MATRIX_FACTORY_LINEAR_WEBHOOK_SECRET: WEBHOOK_SECRET, MATRIX_FACTORY_LINEAR_TOKEN_ENCRYPTION_KEY: key,
    };
    expect(loadFactoryLinearConfig(secrets)?.publicBaseUrl).toBe("https://app.matrix-os.com/");
    expect(loadFactoryLinearConfig({ ...secrets, NEXT_PUBLIC_MATRIX_APP_URL: "https://app.example.com", PLATFORM_PUBLIC_URL: "https://api.example.com" })?.publicBaseUrl)
      .toBe("https://app.example.com/");
  });
});
