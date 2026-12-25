import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { BRAIN_CAPTURE_TEXT_MAX_BYTES, BRAIN_NOTE_MAX_BYTES } from "@matrix-os/contracts/brain";
import { createBrainHarness } from "./brain-test-support.js";

it.each([
  { name: "note PUT", path: "/notes", method: "PUT", max: BRAIN_NOTE_MAX_BYTES, envelope: 64 * 1024 },
  { name: "capture POST", path: "/captures", method: "POST", max: BRAIN_CAPTURE_TEXT_MAX_BYTES, envelope: 8 * 1024 },
])("$name bounds encoded JSON separately from decoded content", async ({ path, method, max, envelope }) => {
  const h = await createBrainHarness({ watchVault: false, env: { MATRIX_BRAIN_INGEST_KILL: "1" } });
  try {
    const body = (text: string) => JSON.stringify(method === "PUT"
      ? { path: "Inbox/Escaped.md", content: text, baseEtag: null }
      : { clientCaptureId: randomUUID(), text });
    const send = (json: string) => h.request(path, { method, body: json, headers: { "content-length": String(Buffer.byteLength(json)) } });
    // JSON.stringify expands this one-byte character to six ASCII bytes.
    const decoded = "\u0001".repeat(max);
    const encoded = body(decoded);
    const limit = 6 * max + envelope;
    expect(Buffer.byteLength(encoded)).toBeGreaterThan(6 * max);
    expect((await send(encoded.padEnd(limit))).status).toBe(200);
    expect((await send(body(decoded).padEnd(limit + 1))).status).toBe(413);
    expect((await send(body("x".repeat(max + 1)))).status).toBe(method === "PUT" ? 413 : 400);
  } finally {
    await h.close();
  }
});
