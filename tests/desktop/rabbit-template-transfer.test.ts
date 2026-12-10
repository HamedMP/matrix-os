import { expect, it, vi } from "vitest";
import { createApiClient } from "@desktop/renderer/src/lib/api";
import { createDesktopRabbitTemplateTransferClient } from "@desktop/renderer/src/lib/rabbit-template-transfer";
import { DESKTOP_REQUEST_SESSION_HEADER, desktopRequestSessionKey } from "@desktop/shared/request-session";

const session = { authGeneration: 7, runtimeSlot: "owned-ab123456" };
const baseUrl = "https://app.matrix.test";
const exportPath = "/api/rabbits/bot_matrixrabbit/template";
const link = { clientRequestId: "req_link_1", url: "https://matrix-os.com/t/rbt-fixture-template-slug" };

function createClient(fetchFn: (url: string, init?: RequestInit) => Promise<Response>) {
  const api = createApiClient({ baseUrl, fetchFn, getRuntimeSlot: () => "primary" });
  return createDesktopRabbitTemplateTransferClient(api, session);
}

it("preserves file and serialized JSON bytes, trusted session and refusal status", async () => {
  const fetchRequest = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(Response.json({ error: "internal detail" }, { status: 403 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  const client = createClient(fetchRequest);
  const file = new Blob(["name: 🎁   \r\n"]);

  await expect(client.importFile({ clientRequestId: "req_file_1", file })).rejects.toMatchObject({ code: "denied" });
  await expect(client.importLink(link)).rejects.toMatchObject({ code: "not_found" });
  const [fileUrl, fileInit] = fetchRequest.mock.calls[0]!;
  const [linkUrl, linkInit] = fetchRequest.mock.calls[1]!;
  expect(fileUrl).toBe(`${baseUrl}/api/rabbits/templates/import-file?clientRequestId=req_file_1&runtime=${session.runtimeSlot}`);
  expect(linkUrl).toBe(`${baseUrl}/api/rabbits/templates/import-link?runtime=${session.runtimeSlot}`);
  expect(fileInit?.body).toBe(file);
  expect(await (linkInit?.body as Blob).text()).toBe(JSON.stringify(link));
  expect(new Headers(fileInit?.headers).get("content-type")).toBe("application/octet-stream");
  expect(new Headers(linkInit?.headers).get("content-type")).toBe("application/json");
  for (const init of [fileInit, linkInit]) {
    expect(init).toMatchObject({ method: "POST", redirect: "error", signal: expect.any(AbortSignal) });
    expect(new Headers(init?.headers).get(DESKTOP_REQUEST_SESSION_HEADER)).toBe(desktopRequestSessionKey(session));
  }
});

it("bounds both the export and mutation response before parsing", async () => {
  const fetchRequest = vi.fn(async (_url: string, _init?: RequestInit) => new Response(" ".repeat(66 * 1024 + 1)));
  const client = createClient(fetchRequest);

  await expect(client.exportTemplate("bot_matrixrabbit")).rejects.toMatchObject({ code: "too_large" });
  await expect(client.importLink(link)).rejects.toMatchObject({ code: "too_large" });
  expect(fetchRequest.mock.calls[0]?.[0]).toBe(`${baseUrl}${exportPath}?runtime=${session.runtimeSlot}`);
  expect(fetchRequest.mock.calls[0]?.[1]).toMatchObject({ method: "GET", cache: "no-store", redirect: "error" });
});

it("propagates the caller's cancellation to the bound native request", async () => {
  const controller = new AbortController();
  const reason = new Error("Hatch closed");
  let transportSignal: AbortSignal | null | undefined;
  const client = createClient(async (_url, init) => {
    transportSignal = init?.signal;
    controller.abort(reason);
    throw reason;
  });

  await expect(client.exportTemplate("bot_matrixrabbit", { signal: controller.signal })).rejects.toBe(reason);
  expect(transportSignal?.aborted).toBe(true);
});
