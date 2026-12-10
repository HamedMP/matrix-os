import type { z } from "zod/v4";
import { APP_OS_OPERATIONS, AppOsTerminalChangeSchema } from "#app-os/operations";
import { TerminalTabIdSchema, TerminalWorkspaceIdSchema } from "#contracts-root";
import { StreamSubscribeInputSchema } from "#public-api/stream";

/** Shared by the gateway route mount and transport descriptions. */
export const PUBLIC_SSE_ROUTE = "/stream/:operation";

/** Public, one-way streams. App OS socket operations have their own wire schemas. */
export const PUBLIC_SSE_STREAMS = {
  "terminal.events": {
    input: StreamSubscribeInputSchema.extend({
      workspaceId: TerminalWorkspaceIdSchema.optional(),
      tabId: TerminalTabIdSchema.optional(),
    }),
    event: AppOsTerminalChangeSchema,
  },
  "views.events": {
    input: APP_OS_OPERATIONS["views.events"].input,
    event: APP_OS_OPERATIONS["views.events"].event,
  },
  "themes.events": {
    input: APP_OS_OPERATIONS["themes.events"].input,
    event: APP_OS_OPERATIONS["themes.events"].event,
  },
} as const;

export type PublicSseStreamName = keyof typeof PUBLIC_SSE_STREAMS;
export type PublicSseInput<N extends PublicSseStreamName> = z.input<(typeof PUBLIC_SSE_STREAMS)[N]["input"]>;
export type PublicSseEvent<N extends PublicSseStreamName> = z.output<(typeof PUBLIC_SSE_STREAMS)[N]["event"]>;

export function isPublicSseStreamName(name: string): name is PublicSseStreamName {
  return Object.hasOwn(PUBLIC_SSE_STREAMS, name);
}

/** Public operations accepted on the App OS socket without an app installation. */
export const PUBLIC_SOCKET_STREAMS: {
  readonly "terminal.tab.attach": (typeof APP_OS_OPERATIONS)["terminal.tab.attach"];
} = { "terminal.tab.attach": APP_OS_OPERATIONS["terminal.tab.attach"] };

export function isPublicSocketStreamName(name: string): name is keyof typeof PUBLIC_SOCKET_STREAMS {
  return Object.hasOwn(PUBLIC_SOCKET_STREAMS, name);
}
