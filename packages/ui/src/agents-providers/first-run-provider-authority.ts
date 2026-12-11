import {
  NATIVE_LOGIN_ADOPTION_PATH, NativeLoginAdoptionResultSchema, NativeLoginAdoptionReviewSchema,
} from "@matrix-os/contracts";
import type { ComputerBinding } from "../computers/computer-binding.js";
import { boundedProviderSettingsJson, ProviderSettingsTransportError } from "./bound-settings-transport.js";

const labels = { claude: "Claude Code", codex: "Codex" } as const;

type Attempt = { offerId: string; loginIds: readonly string[]; idempotencyKey: string };

async function submit(action: "adopt" | "reconcile", binding: ComputerBinding, attempt: Attempt, signal: AbortSignal) {
  const response = await binding.request(`${NATIVE_LOGIN_ADOPTION_PATH}/${action}`, { method: "POST", body: attempt, signal });
  const result = NativeLoginAdoptionResultSchema.safeParse(await boundedProviderSettingsJson(response, 4096));
  if (!result.success || !response.ok && !(response.status === 409 && result.data.status === "review_required")) {
    throw new ProviderSettingsTransportError("unavailable");
  }
  signal.throwIfAborted();
  binding.signal.throwIfAborted();
  if (result.data.status === "settled") {
    return { state: "settled" as const, revision: result.data.revision, results: result.data.results };
  }
  return { state: result.data.status };
}

/** Both shells request the producer through the current host-owned computer binding. */
export const firstRunProviderPort = {
  async read(binding: ComputerBinding, signal: AbortSignal) {
    const response = await binding.request(`${NATIVE_LOGIN_ADOPTION_PATH}/prepare`, { method: "POST", body: {}, signal });
    if (!response.ok) throw new ProviderSettingsTransportError("unavailable");
    const review = NativeLoginAdoptionReviewSchema.parse(await boundedProviderSettingsJson(response, 4096));
    signal.throwIfAborted();
    binding.signal.throwIfAborted();
    return {
      providers: [
        ...review.rows.map(({ harness, state, modelLabel }) => ({
          id: harness, harness, label: labels[harness], status: state, ...(modelLabel ? { modelLabel } : {}),
        })),
        { id: "matrix-ai", label: "Matrix AI", status: review.choices?.matrixAi ?? "unavailable" as const },
      ],
      ...(review.loginDiscovery ? { loginDiscovery: review.loginDiscovery } : {}),
      ...(review.choices?.freeStarter ? { freeStarter: review.choices.freeStarter } : {}),
      ...(review.offer ? { adoption: {
        id: review.offer.id, expiresAt: review.offer.expiresAt,
        logins: review.offer.logins.map(({ id, harness }) => ({ id, providerId: harness, label: labels[harness] })),
      } } : {}),
    };
  },
  adopt: (binding: ComputerBinding, attempt: Attempt, signal: AbortSignal) => submit("adopt", binding, attempt, signal),
  reconcile: (binding: ComputerBinding, attempt: Attempt, signal: AbortSignal) => submit("reconcile", binding, attempt, signal),
};
