import {
  OsViewStateWithExtrasResponseSchema,
  PatchOsViewStateWithExtrasRequestSchema,
  type OsViewStateWithExtrasResponse,
  type PatchOsViewStateWithExtrasRequest,
} from "@matrix-os/contracts";
import { randomUUID } from "../random-uuid";

// swarm-stub: `client.computer(primary).desktop` from WS-2/WS-9 SDK (`packages/client/src/desktop`).
// `@matrix-os/client` is not on main yet, so the Desktop talks to the gateway through this
// thin transport; the integrator moves it into the SDK module once WS-2 A1-A2 lands.

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_CONFLICT_RETRIES = 3;

export class DesktopExtrasHttpError extends Error {
  constructor(readonly status: number) {
    super(`Desktop request failed (${status})`);
    this.name = "DesktopExtrasHttpError";
  }
}

export interface DesktopExtrasTransport {
  /** GET `/api/os-view-state?include=desktopExtras`. Throws `DesktopExtrasHttpError` on a non-2xx. */
  load(signal?: AbortSignal): Promise<unknown>;
  /** PATCH `/api/os-view-state`. Throws `DesktopExtrasHttpError` on a non-2xx. */
  patch(body: PatchOsViewStateWithExtrasRequest): Promise<unknown>;
}

export type DesktopPatchBuilder = (state: OsViewStateWithExtrasResponse) => PatchOsViewStateWithExtrasRequest["patch"] | null;

export interface DesktopExtrasClient {
  /** `null` when the gateway answers `503 unavailable` (flag off) or predates WS-9 (404). */
  load(signal?: AbortSignal): Promise<OsViewStateWithExtrasResponse | null>;
  /**
   * Builds the patch from the latest state and writes it under that revision; on a
   * 409 it re-reads and rebuilds, so a sort or preference change is never lost to a
   * concurrent write from another surface.
   */
  update(base: OsViewStateWithExtrasResponse, build: DesktopPatchBuilder): Promise<OsViewStateWithExtrasResponse>;
}

function newMutationId(): string {
  return `osvm_${randomUUID().replaceAll("-", "")}`;
}

export function createDesktopExtrasClient(transport: DesktopExtrasTransport): DesktopExtrasClient {
  async function load(signal?: AbortSignal): Promise<OsViewStateWithExtrasResponse | null> {
    try {
      return OsViewStateWithExtrasResponseSchema.parse(await transport.load(signal));
    } catch (error: unknown) {
      if (error instanceof DesktopExtrasHttpError && (error.status === 503 || error.status === 404)) return null;
      throw error;
    }
  }

  async function update(
    base: OsViewStateWithExtrasResponse,
    build: DesktopPatchBuilder,
  ): Promise<OsViewStateWithExtrasResponse> {
    let current = base;
    const mutationId = newMutationId();
    for (let attempt = 0; ; attempt += 1) {
      const patch = build(current);
      if (!patch) return current;
      const body = PatchOsViewStateWithExtrasRequestSchema.parse({ baseRevision: current.revision, mutationId, patch });
      try {
        return OsViewStateWithExtrasResponseSchema.parse(await transport.patch(body));
      } catch (error: unknown) {
        if (!(error instanceof DesktopExtrasHttpError && error.status === 409) || attempt >= MAX_CONFLICT_RETRIES) throw error;
        const latest = await load();
        if (!latest) throw error;
        current = latest;
      }
    }
  }

  return { load, update };
}

/** Web transport: same-origin gateway fetches with a timeout. */
export function createFetchDesktopExtrasTransport(
  gatewayUrl: string,
  fetchFn: typeof fetch = (input, init) => fetch(input, init),
): DesktopExtrasTransport {
  async function json(response: Response): Promise<unknown> {
    if (!response.ok) throw new DesktopExtrasHttpError(response.status);
    return response.json();
  }
  return {
    async load(signal) {
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      return json(await fetchFn(`${gatewayUrl}/api/os-view-state?include=desktopExtras`, {
        cache: "no-store",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      }));
    },
    async patch(body) {
      return json(await fetchFn(`${gatewayUrl}/api/os-view-state`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        body: JSON.stringify(body),
      }));
    },
  };
}
