import { createMatrixClient, MatrixClientError } from "@matrix-os/client";
import { afterEach, expect, it, vi } from "vitest";
import { createOnboardingClient } from "../../../packages/ui/src/brain-onboarding/onboarding-client.js";

const id = "11111111-1111-4111-8111-111111111111";
const entity = { id, kind: "person", status: "candidate", revision: 1, evidence: [], data: { name: "Fixture person", email: null, relation: null, sentCount: 0 } };
const stop: Array<() => void> = [];

function clientWith(result: unknown) {
  const call = vi.fn(async () => result);
  const sdk = createMatrixClient({ platformUrl: "", auth: { kind: "session" }, gatewayTransport: { call } });
  stop.push(() => sdk.dispose());
  const rest = vi.fn<Parameters<typeof createOnboardingClient>[0]>().mockRejectedValue(new Error("Unexpected legacy Brain transport"));
  return { onboarding: createOnboardingClient(rest, sdk.brain.entities), call, rest };
}

afterEach(() => { for (const close of stop.splice(0)) close(); });

it("uses the SDK to list just candidates and dismiss the revision shown in Her", async () => {
  const { onboarding, call, rest } = clientWith({ state: "ready", entities: [entity] });
  expect(await onboarding.learnedEntities()).toEqual([entity]);
  expect(call).toHaveBeenLastCalledWith("brain.entities.list", { status: "candidate" }, undefined);
  call.mockResolvedValueOnce({ entity: { ...entity, status: "dismissed", revision: 2 } });
  await onboarding.dismissEntity(id, 1);
  expect(call).toHaveBeenLastCalledWith("brain.entities.dismiss", { id, baseRevision: 1 }, undefined);
  expect(rest).not.toHaveBeenCalled();
});

it("treats only the explicit disabled result as feature absence", async () => {
  const { onboarding, call } = clientWith({ state: "disabled" });
  expect(await onboarding.learnedEntities()).toEqual([]);
  call.mockResolvedValueOnce({ state: "ready", entities: [{ id }] });
  await expect(onboarding.learnedEntities()).rejects.toMatchObject({ code: "unavailable" });
  for (const code of ["offline", "denied", "update_required"] as const) {
    call.mockRejectedValueOnce(new MatrixClientError(code));
    await expect(onboarding.learnedEntities()).rejects.toMatchObject({ code });
  }
  call.mockRejectedValueOnce(new MatrixClientError("conflict"));
  await expect(onboarding.dismissEntity(id, 1)).rejects.toMatchObject({ code: "conflict" });
});
