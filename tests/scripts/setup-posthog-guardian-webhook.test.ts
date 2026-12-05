import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import {
  GUARDIAN_DESTINATION_NAME,
  buildGuardianDestinationPayload,
  ensureGuardianDestination,
  parseArgs,
  planDryRun,
  readGuardianWebhookConfig,
  runSetup,
} from "../../scripts/observability/setup-posthog-alerts.mjs";
import { createPosthogRoutes } from "../../packages/guardian/src/ingest/posthog-route.js";

// Fault detected: the PostHog -> Guardian destination drifting from the
// body/signature contract in packages/guardian/src/ingest/posthog-route.ts,
// duplicating on re-run, or a dry run leaking the HMAC secret or calling the API.

const CONFIG = { apiKey: "phx_test_key", projectId: "123", apiHost: "https://eu.posthog.com" };
const WEBHOOK = { url: "https://ops.example.com/ingest/posthog", secret: "s3cret-value-that-is-long-enough" };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

describe("guardian webhook config", () => {
  it("is opt-in via --with-guardian-webhook and reads secrets from env only", () => {
    expect(parseArgs([])).toEqual({ dryRun: false, withGuardianWebhook: false });
    expect(parseArgs(["--dry-run", "--with-guardian-webhook"])).toEqual({ dryRun: true, withGuardianWebhook: true });
    expect(() => parseArgs(["--secret=x"])).toThrow(/unknown argument/);
    expect(readGuardianWebhookConfig({
      GUARDIAN_POSTHOG_WEBHOOK_URL: WEBHOOK.url,
      POSTHOG_WEBHOOK_SECRET: WEBHOOK.secret,
    })).toEqual(WEBHOOK);
  });

  it.each([
    ["http://ops.example.com/ingest/posthog"],
    ["https://ops.example.com/ingest/pubsub"],
    ["https://ops.example.com/ingest/posthog?x=1"],
    ["https://user:pw@ops.example.com/ingest/posthog"],
  ])("rejects webhook URL %s", (url) => {
    expect(() => readGuardianWebhookConfig({ GUARDIAN_POSTHOG_WEBHOOK_URL: url, POSTHOG_WEBHOOK_SECRET: WEBHOOK.secret }))
      .toThrow(/GUARDIAN_POSTHOG_WEBHOOK_URL/);
  });

  it("rejects a short or missing secret without echoing it", () => {
    const shortSecret = "tooShortSecretValue9";
    let message = "";
    try {
      readGuardianWebhookConfig({ GUARDIAN_POSTHOG_WEBHOOK_URL: WEBHOOK.url, POSTHOG_WEBHOOK_SECRET: shortSecret });
    } catch (err) {
      message = String(err);
    }
    expect(message).toMatch(/POSTHOG_WEBHOOK_SECRET/);
    expect(message).not.toContain(shortSecret);
    expect(() => readGuardianWebhookConfig({ GUARDIAN_POSTHOG_WEBHOOK_URL: WEBHOOK.url })).toThrow(/POSTHOG_WEBHOOK_SECRET/);
  });
});

describe("guardian destination payload", () => {
  const payload = buildGuardianDestinationPayload(WEBHOOK);

  it("filters to the four watched event kinds", () => {
    const expr = JSON.stringify(payload.filters);
    expect(expr).toContain("$exception");
    expect(expr).toContain("matrix_vps_provision_failed");
    expect(expr).toContain("onboarding_failed");
    expect(expr).toContain("journey.%");
  });

  it("signs the exact body it sends with x-posthog-signature and keeps the secret an input", () => {
    expect(payload.hog).toContain("'x-posthog-signature': sha256HmacChainHex([inputs.secret, body])");
    expect(payload.hog).toContain("'body': body");
    expect(payload.hog).not.toContain(WEBHOOK.secret);
    expect(payload.inputs.secret.value).toBe(WEBHOOK.secret);
    expect(payload.inputs_schema.find((i: { key: string }) => i.key === "secret")?.secret).toBe(true);
  });

  it("prefers a clerkUserId property over distinct_id", () => {
    expect(payload.hog).toContain("let owner := event.distinct_id");
    expect(payload.hog).toMatch(/if \(notEmpty\(event\.properties\.clerkUserId\)\) \{\s*owner := event\.properties\.clerkUserId/);
  });

  it("forwards the producers' failure reason as errorCode: errorCode, then failure_code, then reason_kind", () => {
    expect(payload.hog).toMatch(/let errorCode := event\.properties\.errorCode\s+if \(not notEmpty\(errorCode\)\) \{\s*errorCode := event\.properties\.failure_code\s*\}\s+if \(not notEmpty\(errorCode\)\) \{\s*errorCode := event\.properties\.reason_kind\s*\}/);
    expect(payload.hog).toContain("'errorCode': errorCode,");
    expect(payload.hog).not.toContain("'errorCode': event.properties.errorCode");
  });

  it("keeps different forwarded failure reasons in different error classes", async () => {
    const classes: string[] = [];
    const route = createPosthogRoutes({ secret: WEBHOOK.secret, appHost: "eu.posthog.com", onSignal: s => classes.push(s.errorClass) });
    for (const errorCode of ["server_create_failed", "dns_timeout"]) {
      const body = JSON.stringify({ event: { event: "matrix_vps_provision_failed", distinct_id: "user_2abcDEF123", properties: { errorCode } } });
      await route.request("/ingest/posthog", {
        method: "POST",
        headers: { "content-type": "application/json", "x-posthog-signature": createHmac("sha256", WEBHOOK.secret).update(body).digest("hex") },
        body,
      });
    }
    expect(classes).toHaveLength(2);
    expect(classes[0]).toContain("server_create_failed");
    expect(classes[1]).toContain("dns_timeout");
  });

  it("sends the body shape and signature the Guardian route accepts", async () => {
    // Mirror of the Hog template's output for a gateway_product onboarding failure.
    for (const key of ["'event': {", "'event': name", "'distinct_id': owner", "'timestamp': event.timestamp",
      "'properties': props", "'person': {'url': person.url}", "'replayUrl': replay"]) {
      expect(payload.hog).toContain(key);
    }
    const body = JSON.stringify({
      event: { event: "onboarding_failed", distinct_id: "user_2abcDEF123", timestamp: "2026-12-01T00:00:00Z", properties: { phase: "provisioning" } },
      person: { url: "https://eu.posthog.com/project/123/person/user_2abcDEF123" },
      replayUrl: null,
    });
    // HMAC-SHA256(key = inputs.secret, data = body), hex: PostHog's hogvm
    // implements sha256HmacChainHex([key, data]) as createHmac("sha256", key).update(data).
    // The template itself cannot run here: Hog compiles to bytecode only in
    // PostHog's server-side compiler, and @posthog/hogvm executes bytecode only.
    const signals: Array<{ clerkUserId: string }> = [];
    const route = createPosthogRoutes({ secret: WEBHOOK.secret, appHost: "eu.posthog.com", onSignal: s => signals.push(s) });
    const response = await route.request("/ingest/posthog", {
      method: "POST",
      headers: { "content-type": "application/json", "x-posthog-signature": createHmac("sha256", WEBHOOK.secret).update(body).digest("hex") },
      body,
    });
    expect(response.status).toBe(200);
    expect(signals[0]?.clerkUserId).toBe("user_2abcDEF123");
  });
});

describe("ensureGuardianDestination", () => {
  it("creates the destination when none exists", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ results: [], next: null }))
      .mockResolvedValueOnce(jsonResponse({ id: "hf_1" }));
    const result = await ensureGuardianDestination(CONFIG, WEBHOOK, { fetch });
    expect(result).toEqual({ id: "hf_1", created: true });
    expect(fetch.mock.calls[1]![0]).toBe("https://eu.posthog.com/api/projects/123/hog_functions/");
    expect(fetch.mock.calls[1]![1].method).toBe("POST");
  });

  it("converges an existing destination with PATCH instead of duplicating", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ results: [{ id: "hf_9", name: GUARDIAN_DESTINATION_NAME }], next: null }))
      .mockResolvedValueOnce(jsonResponse({ id: "hf_9" }));
    const result = await ensureGuardianDestination(CONFIG, WEBHOOK, { fetch });
    expect(result).toEqual({ id: "hf_9", created: false });
    expect(fetch.mock.calls[1]![0]).toBe("https://eu.posthog.com/api/projects/123/hog_functions/hf_9/");
    expect(fetch.mock.calls[1]![1].method).toBe("PATCH");
  });

  it("is skipped by runSetup unless opted in", async () => {
    const fetch = vi.fn(async (url: string) => {
      if (String(url).includes("hog_functions")) throw new Error("must not call hog_functions");
      if (String(url).includes("dashboards/?")) return jsonResponse({ results: [{ id: 1, name: "Matrix OS Errors" }] });
      return jsonResponse({ results: [{ name: "x" }] });
    });
    await expect(runSetup(CONFIG, { fetch, log: () => {} })).resolves.toBeDefined();
  });
});

describe("dry run", () => {
  it("prints the plan with the secret redacted and makes no API calls", () => {
    const lines: string[] = [];
    planDryRun({ guardianWebhook: WEBHOOK, log: (line: string) => lines.push(line) });
    const out = lines.join("\n");
    expect(out).toContain("Matrix OS Errors");
    expect(out).toContain(GUARDIAN_DESTINATION_NAME);
    expect(out).toContain(WEBHOOK.url);
    expect(out).not.toContain(WEBHOOK.secret);
    expect(out).toContain("<redacted>");
  });
});
