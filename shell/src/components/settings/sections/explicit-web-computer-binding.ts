import { MatrixComputerListSchema, MatrixComputerRuntimeSlotSchema, type MatrixComputer, type MatrixComputerList } from "@matrix-os/contracts";
import { createBindingRequest, type ComputerBinding } from "@matrix-os/ui/computers";
import type { SettingsSession } from "./chat-defaults-session";
import { resolveHostedSettingsComputer } from "./hosted-settings-gateway";

export interface WebHostedComputerInventory {
  ownerId: string;
  key: string;
  list(signal: AbortSignal): Promise<MatrixComputerList>;
  prove(computer: MatrixComputer, signal: AbortSignal): Promise<WebHostedComputerProof | null>;
}

async function readInventory(token: string, signal: AbortSignal): Promise<MatrixComputerList> {
  const response = await fetch("/api/auth/computers?include=owned", {
    credentials: "omit", headers: { Authorization: "Bearer " + token }, redirect: "error", cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) throw new Error("Computer inventory unavailable");
  return MatrixComputerListSchema.parse(await response.json());
}

export interface WebHostedComputerProof {
  readonly gatewayUrl: string;
  readonly machineId: string;
}

interface ExplicitWebComputerBinding extends ComputerBinding {
  verifyTarget(signal: AbortSignal): Promise<void>;
}

export class WebHostedComputerTargetChangedError extends Error {
  override name = "WebHostedComputerTargetChangedError";
}

export type WebHostedComputerBindingFactory = (slot: string, signal: AbortSignal,
  expected?: WebHostedComputerProof) => Promise<ExplicitWebComputerBinding | null>;

function explicitComputerUrl(computer: MatrixComputer) {
  return `${window.location.origin}/vm/${computer.handle}/~runtime/${computer.runtimeSlot}`;
}

/** Separate from the document binding, so a picker target never changes the default runtime. */
export function createExplicitWebComputerScope(ownerId: string, session: SettingsSession, nextGeneration: () => number) {
  let active: AbortController | undefined;
  function stop() {
    active?.abort();
    active = undefined;
  }
  const inventory: WebHostedComputerInventory = {
    ownerId,
    key: session.key,
    async list(caller) {
      if (!active || !session.isCurrent()) throw new DOMException("Computer session changed", "AbortError");
      const signal = AbortSignal.any([active.signal, caller]);
      signal.throwIfAborted();
      const token = await session.token();
      signal.throwIfAborted();
      if (!session.isCurrent()) throw new DOMException("Computer session changed", "AbortError");
      const result = await readInventory(token, signal);
      signal.throwIfAborted();
      if (!session.isCurrent()) throw new DOMException("Computer session changed", "AbortError");
      return result;
    },
    async prove(computer, caller) {
      if (!active || caller.aborted || !session.isCurrent() || computer.kind === "preview" || computer.availability !== "available") return null;
      const signal = AbortSignal.any([active.signal, caller]);
      try {
        const token = await session.token();
        if (signal.aborted || !session.isCurrent()) return null;
        const gatewayUrl = explicitComputerUrl(computer);
        const result = await resolveHostedSettingsComputer(gatewayUrl, signal, token);
        return !signal.aborted && session.isCurrent() && result?.gatewayUrl === gatewayUrl && result.machineId
          ? { gatewayUrl, machineId: result.machineId } : null;
      } catch (error: unknown) {
        if (!signal.aborted) console.warn("[computer-binding] Runtime identity unavailable", error instanceof Error ? error.name : "UnknownError");
        return null;
      }
    },
  };
  const bind: WebHostedComputerBindingFactory = async (slot, caller, expected) => {
    if (!active || caller.aborted || !MatrixComputerRuntimeSlotSchema.safeParse(slot).success) return null;
    const retired = new AbortController();
    const signal = AbortSignal.any([active.signal, caller, retired.signal]);
    function connectionChanged() {
      return new WebHostedComputerTargetChangedError("Computer connection changed");
    }
    function retireTarget(): never {
      retired.abort();
      throw connectionChanged();
    }
    function assertCurrent(requestSignal: AbortSignal) {
      if (!session.isCurrent() || !navigator.onLine) retired.abort();
      if (requestSignal.aborted || signal.aborted) throw connectionChanged();
    }
    async function bearerFor(requestSignal: AbortSignal) {
      assertCurrent(requestSignal);
      const ownerBearer = await session.token();
      assertCurrent(requestSignal);
      return ownerBearer;
    }

    try {
      const token = await bearerFor(signal);
      const inventory = await readInventory(token, signal);
      const computer = inventory.items.find(item => item.runtimeSlot === slot);
      assertCurrent(signal);
      if (expected && (!computer || computer.kind === "preview" || explicitComputerUrl(computer) !== expected.gatewayUrl)) retireTarget();
      if (!computer || computer.kind === "preview" || computer.availability !== "available") return null;

      const gatewayUrl = explicitComputerUrl(computer);
      const selected = await resolveHostedSettingsComputer(gatewayUrl, signal, token);
      assertCurrent(signal);
      if (expected && (selected?.machineId !== expected.machineId || selected.gatewayUrl !== gatewayUrl)) retireTarget();
      if (!selected?.machineId || selected.gatewayUrl !== gatewayUrl) return null;
      const target = { ownerId, machineId: selected.machineId, runtimeSlot: selected.runtimeSlot };
      async function verifiedBearer(requestSignal: AbortSignal, checkInventory = false) {
        const ownerBearer = await bearerFor(requestSignal);
        if (checkInventory) {
          const current = (await readInventory(ownerBearer, requestSignal)).items.find(item => item.runtimeSlot === slot);
          assertCurrent(requestSignal);
          if (!current || current.kind === "preview" || explicitComputerUrl(current) !== gatewayUrl) retireTarget();
          if (current.availability !== "available") throw new Error("Computer unavailable");
        }
        let latest: Awaited<ReturnType<typeof resolveHostedSettingsComputer>>;
        try {
          latest = await resolveHostedSettingsComputer(gatewayUrl, requestSignal, ownerBearer);
        } catch (error: unknown) {
          if (!requestSignal.aborted) {
            retired.abort();
            console.warn("[computer-binding] Runtime identity unavailable", error instanceof Error ? error.name : "UnknownError");
          }
          throw connectionChanged();
        }
        assertCurrent(requestSignal);
        if (latest?.gatewayUrl !== gatewayUrl || latest.machineId !== target.machineId || latest.runtimeSlot !== target.runtimeSlot) {
          retired.abort();
          throw connectionChanged();
        }
        return ownerBearer;
      }
      return {
        kind: "hosted", computerId: `computer:${target.runtimeSlot}`, generation: nextGeneration(), target, signal,
        async verifyTarget(callerSignal = signal) {
          await verifiedBearer(AbortSignal.any([signal, callerSignal]), expected !== undefined);
        },
        request: createBindingRequest({ target, signal, transport: async (path, init) => {
          const ownerBearer = await verifiedBearer(init.signal);
          assertCurrent(init.signal);
          const headers = new Headers(init.headers);
          headers.set("Authorization", "Bearer " + ownerBearer);
          // Explicit proxy responses may set the global route cookie. Omit cookies even on same-origin requests.
          const response = await fetch(gatewayUrl + path, { ...init, headers,
            credentials: "omit", redirect: "error", cache: "no-store", signal: init.signal });
          assertCurrent(init.signal);
          return response;
        } }),
      };
    } catch (error: unknown) {
      if (expected && error instanceof WebHostedComputerTargetChangedError) throw error;
      if (!signal.aborted) console.warn("[computer-binding] Explicit runtime unavailable", error instanceof Error ? error.name : "UnknownError");
      return null;
    }
  };
  return {
    bind, inventory, stop,
    start() { stop(); active = new AbortController(); },
  };
}
