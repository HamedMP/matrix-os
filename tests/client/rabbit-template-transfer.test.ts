import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import {
  canonicalRabbitTemplateJson, DEFAULT_RABBIT_SLIDERS, MATRIX_RABBIT_LOOK, RABBIT_TEMPLATE_MAX_BYTES,
  type HatchDraft, type RabbitTemplateLink, type RabbitTemplateV1,
} from "@matrix-os/contracts/rabbits";
import { createRabbitTemplateTransferClient } from "../../packages/client/src/rabbits/template-transfer.js";
import type { StudioRequest } from "../../packages/client/src/studio/schedule-gateways.js";

const rabbitId = "bot_pixel1234";
const clientRequestId = "req_template_move";
const timestamp = "2026-12-11T00:00:00.000Z";
const template: RabbitTemplateV1 = {
  schemaVersion: 1,
  character: {
    name: "Pixel", career: "Engineer", purpose: "Check CI", aspirations: [],
    look: MATRIX_RABBIT_LOOK, traitChips: [], sliders: DEFAULT_RABBIT_SLIDERS,
  },
  autonomyPreference: "ask_risky", approvalRules: {}, triggers: [],
};
const version = { template, sha256: createHash("sha256").update(canonicalRabbitTemplateJson(template)).digest("hex") };
const link: RabbitTemplateLink = {
  slug: "pixel-1234", version, audience: { kind: "public" }, requireSignIn: true,
  expiresAt: null, revokedAt: null,
};
const url = `https://matrix-os.com/t/${link.slug}`;
const draft: HatchDraft = {
  draftId: "hdr_pixel12345678901", step: "purpose", source: "import", payload: { name: "Pixel" },
  revision: 1, createdAt: timestamp, updatedAt: timestamp, expiresAt: timestamp, hatchedRabbitId: null,
};

function fixedResponse(body: unknown, status = 200) {
  return vi.fn<StudioRequest>().mockImplementation(async () => Response.json(body, { status }));
}

function streamedResponse(...chunks: Uint8Array[]) {
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  }));
}

describe("first-party Rabbit template transfer client", () => {
  it("exports and publishes through the exact REST routes on the source transport", async () => {
    const request = vi.fn<StudioRequest>()
      .mockResolvedValueOnce(Response.json(version))
      .mockResolvedValueOnce(Response.json({ link }, { status: 201 }));
    const client = createRabbitTemplateTransferClient(request);
    const input = { clientRequestId, audience: { kind: "public" as const }, requireSignIn: true };

    await expect(client.exportTemplate(rabbitId)).resolves.toEqual(version);
    await expect(client.publish(rabbitId, input)).resolves.toEqual(link);
    expect(request).toHaveBeenNthCalledWith(1, `/api/rabbits/${rabbitId}/template`, expect.objectContaining({
      method: "GET", cache: "no-store", redirect: "error", signal: expect.any(AbortSignal),
    }));
    expect(request).toHaveBeenNthCalledWith(2, `/api/rabbits/${rabbitId}/template/publish`, expect.objectContaining({
      method: "POST", body: JSON.stringify(input),
    }));
    const headers = new Headers(request.mock.calls[1]?.[1]?.headers);
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.has("authorization")).toBe(false);
    expect(headers.has("x-matrix-rabbit-template-session")).toBe(false);
  });

  it("preserves file bytes and returns the same committed draft ID from retries on the destination transport", async () => {
    const request = vi.fn<StudioRequest>()
      .mockResolvedValueOnce(Response.json({ draft }, { status: 201 }))
      .mockResolvedValueOnce(Response.json({ draft }));
    const client = createRabbitTemplateTransferClient(request);
    const bytes = new TextEncoder().encode("# Template – exact bytes\r\nname: Píxel\r\n");
    const file = new Blob([bytes], { type: "application/yaml" });

    await expect(client.importFile({ clientRequestId, file })).resolves.toEqual(draft);
    await expect(client.importFile({ clientRequestId, file })).resolves.toEqual(draft);
    expect(request).toHaveBeenCalledTimes(2);
    for (const [path, init] of request.mock.calls) {
      expect(path).toBe(`/api/rabbits/templates/import-file?clientRequestId=${clientRequestId}`);
      expect(init?.method).toBe("POST");
      expect(init?.body).toBe(file);
      expect(new Uint8Array(await (init?.body as Blob).arrayBuffer())).toEqual(bytes);
      expect(new Headers(init?.headers).get("content-type")).toBe("application/octet-stream");
    }
  });

  it("imports a Matrix link with only its URL and stable request ID, including retries after Hatch", async () => {
    const alreadyHatched = { ...draft, hatchedRabbitId: rabbitId };
    const request = fixedResponse({ draft: alreadyHatched });
    const client = createRabbitTemplateTransferClient(request);

    await expect(client.importLink({ clientRequestId, url })).resolves.toEqual(alreadyHatched);
    expect(request).toHaveBeenCalledExactlyOnceWith("/api/rabbits/templates/import-link", expect.objectContaining({
      method: "POST", body: JSON.stringify({ clientRequestId, url }),
    }));
  });

  it("rejects malformed, unauthorized-field and oversized inputs before invoking the bound transport", async () => {
    const request = fixedResponse({ draft });
    const client = createRabbitTemplateTransferClient(request);
    const input = { clientRequestId, url, runtimeSlot: "another-computer" };
    await expect(client.exportTemplate("../drafts")).rejects.toMatchObject({ code: "invalid_request" });
    await expect(client.importLink({ clientRequestId, url: "https://example.com/t/pixel-1234" })).rejects.toMatchObject({ code: "invalid_request" });
    await expect(client.importLink(input)).rejects.toMatchObject({ code: "invalid_request" });
    await expect(client.importFile({ clientRequestId, file: new Blob() })).rejects.toMatchObject({ code: "invalid_request" });
    await expect(client.importFile({ clientRequestId, file: new Blob([new Uint8Array(RABBIT_TEMPLATE_MAX_BYTES + 1)]) })).rejects.toMatchObject({ code: "too_large" });
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps opaque gateway denials and declines unrelated draft responses without a fallback write", async () => {
    const request = vi.fn<StudioRequest>()
      .mockResolvedValueOnce(Response.json({ error: "private team details" }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ draft: { ...draft, source: "blank" } }));
    const client = createRabbitTemplateTransferClient(request);
    await expect(client.importLink({ clientRequestId, url })).rejects.toMatchObject({ code: "not_found", message: "Not found" });
    await expect(client.importLink({ clientRequestId, url })).rejects.toMatchObject({ code: "unavailable" });
    expect(request.mock.calls.map(([path]) => path)).toEqual([
      "/api/rabbits/templates/import-link", "/api/rabbits/templates/import-link",
    ]);
  });

  it("caps replies from the transport and does not send an already canceled request", async () => {
    const request = vi.fn<StudioRequest>().mockResolvedValue(streamedResponse(
      new Uint8Array(RABBIT_TEMPLATE_MAX_BYTES), new Uint8Array(RABBIT_TEMPLATE_MAX_BYTES),
    ));
    const client = createRabbitTemplateTransferClient(request);
    await expect(client.exportTemplate(rabbitId)).rejects.toMatchObject({ code: "too_large" });
    const controller = new AbortController();
    const reason = new Error("destination switched");
    controller.abort(reason);
    await expect(client.importLink({ clientRequestId, url }, { signal: controller.signal })).rejects.toBe(reason);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("decodes characters split across chunks and rejects invalid UTF-8 before parsing JSON", async () => {
    const unicodeTemplate = { ...template, character: { ...template.character, name: "Píxel" } };
    const reply = { template: unicodeTemplate, sha256: createHash("sha256").update(canonicalRabbitTemplateJson(unicodeTemplate)).digest("hex") };
    const bytes = new TextEncoder().encode(JSON.stringify(reply));
    const split = bytes.indexOf(0xc3) + 1;
    const invalid = bytes.slice();
    invalid[split] = 0xff;
    const request = vi.fn<StudioRequest>()
      .mockResolvedValueOnce(streamedResponse(bytes.slice(0, split), bytes.slice(split)))
      .mockResolvedValueOnce(streamedResponse(invalid));
    const client = createRabbitTemplateTransferClient(request);

    await expect(client.exportTemplate(rabbitId)).resolves.toEqual(reply);
    await expect(client.exportTemplate(rabbitId)).rejects.toMatchObject({ code: "unavailable" });
  });

  it.each(["caller", "deadline"] as const)("releases a stalled response body on %s cancellation", async (kind) => {
    const cancel = vi.fn();
    let startReading!: () => void;
    const reading = new Promise<void>((resolve) => { startReading = resolve; });
    const body = new ReadableStream<Uint8Array>({ pull: startReading, cancel }, { highWaterMark: 0 });
    const request = vi.fn<StudioRequest>().mockResolvedValue(new Response(body));
    const client = createRabbitTemplateTransferClient(request);
    const controller = new AbortController();
    const reason = new Error("destination switched");
    const outcome = client.exportTemplate(rabbitId, { signal: controller.signal, timeoutMs: kind === "deadline" ? 20 : 1000 })
      .then(() => null, (error: unknown) => error);

    await reading;
    if (kind === "caller") controller.abort(reason);
    const error = await Promise.race([outcome, delay(250, "read did not stop")]);
    if (kind === "caller") expect(error).toBe(reason);
    else expect(error).toMatchObject({ code: "timeout" });
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
  });

  it("enforces the deadline while waiting for headers and releases a late reply", async () => {
    let reply!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => { reply = resolve; });
    const request = vi.fn<StudioRequest>().mockReturnValue(response);
    const client = createRabbitTemplateTransferClient(request);
    const outcome = client.exportTemplate(rabbitId, { timeoutMs: 20 }).then(() => null, (error: unknown) => error);

    const error = await Promise.race([outcome, delay(250, "request did not stop")]);
    const cancel = vi.fn();
    reply(new Response(new ReadableStream<Uint8Array>({ cancel })));
    expect(error).toMatchObject({ code: "timeout" });
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
  });
});
