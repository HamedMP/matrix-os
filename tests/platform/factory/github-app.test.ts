import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createFactoryGithubApp } from "../../../packages/platform/src/factory/github-app.js";
import { FactoryGithubUnavailableError } from "../../../packages/platform/src/factory/github-token.js";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const config = { appId: "1", privateKey, webhookSecret: "s".repeat(32), botLoginOverride: null, allowedAccounts: new Set(["acme"]), seedSources: [] };
const installation = { id: 7, account: { login: "acme", type: "Organization" } };

/** A chunked body (no Content-Length) that streams `chunks` copies of `chunk`; `pulled` counts what was read. */
const pulled = { count: 0 };
function streamed(chunk: string, chunks: number): Response {
  const bytes = new TextEncoder().encode(chunk);
  let sent = 0;
  return new Response(new ReadableStream<Uint8Array>({ pull(controller) { pulled.count += 1; if (sent++ < chunks) controller.enqueue(bytes); else controller.close(); } }), { status: 200 });
}

describe("factory GitHub app client", () => {
  // Fault detected: a chunked GitHub answer was buffered whole before its size was checked.
  it("refuses a body past the cap while it streams and reads a normal one", async () => {
    const huge = createFactoryGithubApp({ config, log: () => undefined, fetchImpl: (async () => streamed("x".repeat(64 * 1024), 64)) as typeof fetch });
    await expect(huge.repoInstallation("acme/demo")).rejects.toBeInstanceOf(FactoryGithubUnavailableError);
    expect(pulled.count).toBeLessThan(20); // 1 MiB cap / 64 KiB chunks: stops after the 17th chunk, not all 64
    const normal = createFactoryGithubApp({ config, log: () => undefined, fetchImpl: (async () => streamed(JSON.stringify(installation), 1)) as typeof fetch });
    await expect(normal.repoInstallation("acme/demo")).resolves.toEqual({ installationId: 7, account: "acme", accountType: "Organization" });
  });
});
