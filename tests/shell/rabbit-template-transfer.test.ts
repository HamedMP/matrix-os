// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createShellRabbitTemplateTransferClient } from "../../shell/src/lib/rabbit-template-transfer";

afterEach(() => {
  window.history.replaceState({}, "", "/");
  vi.unstubAllGlobals();
});

it.each([
  "/vm/alice?runtime=owned-ab123456",
  "/vm/alice/~runtime/owned-ab123456/canvas?runtime=primary",
])("keeps the original document computer and file bytes for %s", async (documentPath) => {
  window.history.replaceState({}, "", documentPath);
  const fetchRequest = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", fetchRequest);
  const client = createShellRabbitTemplateTransferClient();
  window.history.replaceState({}, "", "/vm/alice?runtime=primary");
  const file = new Blob(["name: 🎁  \n"]);

  await expect(client.importFile({ clientRequestId: "req_file_1", file })).rejects.toMatchObject({ code: "unauthorized" });
  const [url, init] = fetchRequest.mock.calls[0]!;
  expect(url).toBe(`${window.location.origin}/vm/alice/~runtime/owned-ab123456/api/rabbits/templates/import-file?clientRequestId=req_file_1`);
  expect(init).toMatchObject({ method: "POST", cache: "no-store", credentials: "same-origin", redirect: "error", signal: expect.any(AbortSignal) });
  expect(init?.body).toBe(file);
  expect(new Headers(init?.headers).get("content-type")).toBe("application/octet-stream");
});
