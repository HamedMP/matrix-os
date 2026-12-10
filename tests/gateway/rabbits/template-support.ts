import { RABBIT_TEMPLATE_SESSION_HEADER, RabbitTemplateSessionTupleSchema } from "@matrix-os/contracts/rabbits";
import { FLAGS_ON } from "./support.js";

export const SOURCE_MACHINE = "8b97cfc9-94c5-4581-9ae8-21b48ea8ec93";
export const RECIPIENT_MACHINE = "aa70a7c7-a1ba-41d7-88ef-0c1b2ceec6bc";

export function templateRuntimeEnv(owner: string, handle: string, slot: string, machineId: string) {
  return { ...FLAGS_ON, MATRIX_USER_ID: owner, MATRIX_HANDLE: handle, MATRIX_RUNTIME_SLOT: slot, MATRIX_MACHINE_ID: machineId,
    PLATFORM_INTERNAL_URL: "https://platform.fixture.invalid", MATRIX_SYNC_RUNTIME_TOKEN: `fixture-${slot}` };
}

export const templateSessionHeaders = { "x-test-source": "platform-verified", [RABBIT_TEMPLATE_SESSION_HEADER]: "fixture-owner-proof" };

export function answerTemplateSession(target: URL, init: RequestInit | undefined): Response {
  const parsed = RabbitTemplateSessionTupleSchema.parse(JSON.parse(String(init?.body)));
  const headers = new Headers(init?.headers);
  if (target.searchParams.get("runtimeSlot") !== parsed.runtimeSlot
      || headers.get(RABBIT_TEMPLATE_SESSION_HEADER) !== templateSessionHeaders[RABBIT_TEMPLATE_SESSION_HEADER]
      || headers.get("authorization") !== `Bearer fixture-${parsed.runtimeSlot}`) return Response.json({ error: "forbidden" }, { status: 403 });
  return Response.json({ verified: { ...parsed, expiresAt: Date.now() + 15_000 } });
}
