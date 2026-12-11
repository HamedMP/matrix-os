// @vitest-environment jsdom
import { CHAT_EXPECTED_TARGET_HEADER, encodeChatExpectedTargetHeader } from "@matrix-os/contracts";
import { isRabbitTemplateBrowserBindingPath } from "@matrix-os/contracts/public-api";
import { afterEach, expect, it, vi } from "vitest";
import { createShellRabbitTemplateTransferClient } from "../../shell/src/lib/rabbit-template-transfer";

const ownerId = "user_rabbit";
const runtime = { handle: "alice", runtimeSlot: "owned-ab123456", machineId: "4a246173-924a-4c36-b7cd-ea993a5a491a" };
const target = encodeChatExpectedTargetHeader({ ownerId, machineId: runtime.machineId, runtimeSlot: runtime.runtimeSlot });
const draftId = "hdr_0000000000000001";

afterEach(() => {
  vi.unstubAllGlobals();
});

function fixture() {
  const origin = window.location.origin;
  const selected = `${origin}/vm/${runtime.handle}/~runtime/${runtime.runtimeSlot}`;
  let liveCookie = "old-session";
  let current = true;
  const session = { key: "owner/original-session", isCurrent: () => current, token: vi.fn(async () => "original-clerk-assertion") };
  const fetchRequest = vi.fn<typeof fetch>(async (url, init) => {
    const requestUrl = String(url);
    if (requestUrl.endsWith("/api/system/info")) {
      if (requestUrl === `${origin}/api/system/info`) return Response.json({ runtime });
      return Response.json({ runtime }, { headers: { [CHAT_EXPECTED_TARGET_HEADER]: target } });
    }
    const headers = new Headers(init?.headers);
    const principal = init?.credentials === "omit" ? headers.get("authorization") : liveCookie;
    return Response.json({ principal }, { status: 401 });
  });
  vi.stubGlobal("fetch", fetchRequest);
  const options = { gatewayUrl: origin, ownerId, session, isCurrent: () => true, signal: new AbortController().signal };
  return { selected, session, fetchRequest, options, switchCookie: () => { liveCookie = "replacement-session"; },
    expire: () => { current = false; } };
}

it("keeps the original assertion and explicit runtime on REST imports and exact draft calls after a cookie switch", async () => {
  const { selected, fetchRequest, options, switchCookie } = fixture();
  const { transfer, rabbits, runtimeSlot } = await createShellRabbitTemplateTransferClient(options);
  expect(runtimeSlot).toBe(runtime.runtimeSlot);
  expect(fetchRequest.mock.calls[1]).toEqual([`${selected}/api/system/info`, expect.objectContaining({ credentials: "omit" })]);
  // The replacement cookie is already live, but the mounted UI still reports the old authority.
  switchCookie();
  const file = new Blob(["name: 🎁  \n"]);
  await expect(transfer.importFile({ clientRequestId: "req_file_1", file })).rejects.toMatchObject({ code: "unauthorized" });
  await expect(rabbits.drafts.get({ draftId })).rejects.toMatchObject({ code: "unauthorized" });
  await expect(rabbits.drafts.update({ draftId, patch: { baseRevision: 3, step: "personality" } }))
    .rejects.toMatchObject({ code: "unauthorized" });

  const calls = fetchRequest.mock.calls.slice(2);
  expect(calls.map(([url]) => url)).toEqual([
    `${selected}/api/rabbits/templates/import-file?clientRequestId=req_file_1`,
    `${selected}/api/v1/rabbits.drafts.get`,
    `${selected}/api/v1/rabbits.drafts.update`,
  ]);
  expect(calls[0]?.[1]?.body).toBe(file);
  expect(JSON.parse(String(calls[1]?.[1]?.body))).toEqual({ draftId });
  expect(JSON.parse(String(calls[2]?.[1]?.body))).toEqual({ draftId, patch: { baseRevision: 3, step: "personality" } });
  for (const [, init] of calls) {
    expect(init).toMatchObject({ credentials: "omit", redirect: "error", cache: "no-store", signal: expect.any(AbortSignal) });
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer original-clerk-assertion");
    expect(headers.get(CHAT_EXPECTED_TARGET_HEADER)).toBe(target);
  }
});

it("disables both clients if their session changes while the assertion is loading", async () => {
  const { fetchRequest, options, session, expire } = fixture();
  const { transfer, rabbits } = await createShellRabbitTemplateTransferClient(options);
  fetchRequest.mockClear();
  session.token.mockImplementationOnce(async () => { expire(); return "original-clerk-assertion"; });
  await expect(transfer.importFile({ clientRequestId: "req_file_1", file: new Blob(["name: Sample"]) })).rejects.toThrow();
  await expect(rabbits.drafts.get({ draftId })).rejects.toThrow();
  expect(fetchRequest).not.toHaveBeenCalled();
});

it("refuses a cross-origin input and an unverified explicit runtime before exposing either client", async () => {
  const { fetchRequest, options, session } = fixture();
  await expect(createShellRabbitTemplateTransferClient({ ...options, gatewayUrl: "https://other.invalid" })).rejects.toThrow();
  expect(fetchRequest).not.toHaveBeenCalled();
  expect(session.token).not.toHaveBeenCalled();
  fetchRequest.mockResolvedValueOnce(Response.json({ runtime })).mockResolvedValueOnce(Response.json({ runtime }));
  await expect(createShellRabbitTemplateTransferClient(options)).rejects.toThrow();
  expect(fetchRequest).toHaveBeenCalledTimes(2);
});

it("refuses discovery that disagrees with the document's declared slot", async () => {
  const { fetchRequest, options, session } = fixture();
  fetchRequest.mockResolvedValueOnce(Response.json({ runtime }));
  await expect(createShellRabbitTemplateTransferClient({
    ...options, gatewayUrl: `${options.gatewayUrl}/vm/alice/~runtime/primary`,
  })).rejects.toMatchObject({ code: "unavailable" });
  expect(fetchRequest).toHaveBeenCalledTimes(1);
  expect(session.token).not.toHaveBeenCalled();
});

it("returns the verified machine ID across route aliases and picks up a replacement at the same route", async () => {
  const { options, fetchRequest } = fixture();
  const alias = `${options.gatewayUrl}/vm/alice`;
  const explicit = `${alias}/~runtime/primary`;
  const bind = (gatewayUrl: string, machineId: string) => {
    const computer = { ...runtime, runtimeSlot: "primary", machineId };
    const expectedTarget = encodeChatExpectedTargetHeader({ ownerId, machineId, runtimeSlot: computer.runtimeSlot });
    fetchRequest.mockResolvedValueOnce(Response.json({ runtime: computer }))
      .mockResolvedValueOnce(Response.json({ runtime: computer }, { headers: { [CHAT_EXPECTED_TARGET_HEADER]: expectedTarget } }));
    return createShellRabbitTemplateTransferClient({ ...options, gatewayUrl });
  };
  const original = await bind(alias, runtime.machineId);
  expect(original).toMatchObject({ machineId: runtime.machineId, runtimeSlot: "primary" });
  expect(await bind(explicit, runtime.machineId)).toMatchObject({ machineId: runtime.machineId, runtimeSlot: "primary" });
  const replacementId = "1276334c-623d-49c7-8abc-6ef715f70cfa";
  expect(await bind(explicit, replacementId)).toMatchObject({ machineId: replacementId, runtimeSlot: "primary" });
});

it("limits the binding to registered Rabbit calls and the existing verification and transfer routes", () => {
  expect(isRabbitTemplateBrowserBindingPath("POST", "/api/v1/rabbits.life_events.list")).toBe(true);
  expect(isRabbitTemplateBrowserBindingPath("POST", "/api/v1/rabbits.unknown")).toBe(false);
  expect(isRabbitTemplateBrowserBindingPath("POST", "/api/v1/rabbits.life_events.unknown")).toBe(false);
  expect(isRabbitTemplateBrowserBindingPath("POST", "/api/v1/system.describe")).toBe(false);
  expect(isRabbitTemplateBrowserBindingPath("GET", "/api/v1/rabbits.life_events.list")).toBe(false);
  expect(isRabbitTemplateBrowserBindingPath("POST", "/api/v1/rabbits.life_events.list/extra")).toBe(false);
});
