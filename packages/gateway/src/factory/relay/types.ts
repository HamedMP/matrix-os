/**
 * The relay between the coordinator and runners (spec 2730 "Architecture").
 * Production sends through the platform (`platform-client.ts`), which signs an
 * envelope for the target and calls its deliver route; local test mode and
 * tests use `in-memory.ts`. Both deliver to the same `FactoryDeliverHandler`s.
 */
import type { FactoryRelayMessage, FactoryRelayMessageOf, FactoryRelayMessageType } from "@matrix-os/contracts/factory";

/** What a delivery returned: the target's HTTP status and JSON body. Failures to reach it are statuses too, never throws. */
export interface FactoryRelayResult {
  status: number;
  body?: unknown;
}

export interface FactoryRelaySendOptions {
  /** Wake a sleeping target first (platform relay only; 60 s timeout instead of 15 s). */
  wake?: boolean;
}

export interface FactoryRelay {
  send(targetSlot: string, message: FactoryRelayMessage, options?: FactoryRelaySendOptions): Promise<FactoryRelayResult>;
}

/** Handles one delivered message. `origin.slot` is the sender's runtime slot, verified by the envelope. */
export interface FactoryDeliverHandler<M extends FactoryRelayMessage = FactoryRelayMessage> {
  (message: M, origin: { slot: string }): Promise<FactoryRelayResult>;
}

/** Handlers by message type, as the runner (`FactoryRunner.handlers()`) and coordinator provide them. */
export type FactoryDeliverHandlers = {
  [T in FactoryRelayMessageType]?: FactoryDeliverHandler<FactoryRelayMessageOf<T>>;
};
