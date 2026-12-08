import type { Hono } from 'hono';
import type { MatrixTelemetryEvent } from '@matrix-os/observability';

export type PlatformApp = Hono<{
  Variables: {
    platformUserId: string;
    platformHandle: string;
    internalContainerHandle: string;
    internalContainerClerkUserId: string;
  };
}> & {
  capturePlatformEvent(
    event: MatrixTelemetryEvent,
    properties: Record<string, string | number | boolean | null | undefined>,
    options?: { distinctId?: string },
  ): void;
  shutdownPostHog(): Promise<void>;
  shutdownBrowserApprovals?(): Promise<void>;
  /** Spec 2786: stops the Store checks worker (releases its lease). */
  shutdownStore?(): Promise<void>;
  shutdownApiTokenRevocations?(): Promise<void>;
};
