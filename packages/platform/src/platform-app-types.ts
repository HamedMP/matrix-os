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
  /** Stops fleet admin workers and closes their resources (spec 2731). */
  shutdownFleetAdmin?(): Promise<void>;
  /** Starts fleet admin background workers; worker role only (spec 2731). */
  startFleetAdminWorkers?(): void;
};
