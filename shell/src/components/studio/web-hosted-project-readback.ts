import {
  StudioHostedProjectCheckoutResponseSchema, StudioProjectCheckoutError, studioHostedProjectCheckoutPath,
  type StudioComputerId, type StudioProjectId,
} from "@matrix-os/contracts/studio";
import type { ComputerBinding } from "@matrix-os/ui/computers";

const READ_TIMEOUT_MS = 10_000;

export async function readWebHostedProject(binding: ComputerBinding, { computerId, projectId, path }: {
  computerId: StudioComputerId; projectId: StudioProjectId; path?: string;
}, signal?: AbortSignal) {
  if (binding.computerId !== computerId || computerId !== `computer:${binding.target.runtimeSlot}`) {
    throw new StudioProjectCheckoutError("wrong_target");
  }
  const lifetime = AbortSignal.any([binding.signal, AbortSignal.timeout(READ_TIMEOUT_MS), ...(signal ? [signal] : [])]);
  lifetime.throwIfAborted();
  const response = await binding.request(studioHostedProjectCheckoutPath(projectId), {
    expectedTarget: true, signal: lifetime, timeoutMs: READ_TIMEOUT_MS,
  });
  if (!response.ok) {
    const code = response.status === 404 ? "not_found" : response.status === 409 ? "wrong_target" : "unavailable";
    throw new StudioProjectCheckoutError(code);
  }
  const payload: unknown = await response.json();
  lifetime.throwIfAborted();
  const project = StudioHostedProjectCheckoutResponseSchema.safeParse(payload).data?.project;
  const checkout = project?.checkouts[0];
  if (project?.projectId !== projectId || checkout?.computerId !== computerId || (path !== undefined && checkout.path !== path)) {
    throw new StudioProjectCheckoutError("wrong_target");
  }
  return project;
}
