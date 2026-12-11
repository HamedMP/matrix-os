import {
  APP_OS_OPERATIONS, type AppOsCallName, type AppOsInput, type AppOsOperation, type AppOsOutput,
} from "@matrix-os/contracts/app-os";
import {
  isStudioUiOperation, PUBLIC_API_BINDINGS, studioUiResponseSchema,
  type PublicApiOperationName, type StudioUiOperationName, type StudioUiSelection,
} from "@matrix-os/contracts/public-api";
import type { SidebarUiConfigV2, UiConfig, UiConfigSurface } from "@matrix-os/contracts/studio";
import { MatrixClientError } from "./errors.js";
import type { CallOptions, ClientTransport } from "./transport.js";

/** Public gateway calls: bound, `kind: "call"`, served by a computer. */
export type GatewayCallName = Extract<PublicApiOperationName, AppOsCallName> extends infer N
  ? N extends AppOsCallName ? ((typeof APP_OS_OPERATIONS)[N]["target"] extends "gateway" ? N : never) : never : never;

type StudioUiResult<Input> = Input extends { surface: infer S extends UiConfigSurface }
  ? S extends "sidebar"
    ? Input extends { sidebarConfigVersion: 2 } ? SidebarUiConfigV2
      : "sidebarConfigVersion" extends keyof Input ? UiConfig<"sidebar"> | SidebarUiConfigV2 : UiConfig<"sidebar">
    : UiConfig<S>
  : never;

type CallFn<N extends AppOsCallName> = N extends StudioUiOperationName
  ? <Input extends AppOsInput<N>>(input: Input, options?: CallOptions) => Promise<StudioUiResult<Input>>
  : (...args: {} extends AppOsInput<N> ? [input?: AppOsInput<N>, options?: CallOptions] : [input: AppOsInput<N>, options?: CallOptions]) => Promise<AppOsOutput<N>>;

type Children<Names extends string, P extends string> = Names extends `${P}${infer R}` ? R : never;
type Node<Names extends string, P extends string> = {
  [K in Children<Names, P> as K extends `${infer H}.${string}` ? H : K]:
    K extends `${infer H}.${string}` ? Node<Names, `${P}${H}.`> : `${P}${K}` extends AppOsCallName ? CallFn<`${P}${K}`> : never;
};
/** `client.terminal.tabs.list()`, `client.system.describe()`, … generated from the bindings (spec 2773 S1). */
export type GatewayNamespaces = Node<GatewayCallName, "">;

/**
 * Public platform calls. `computers.*` and the token administration calls have
 * hand-written namespaces (client.computers, client.tokens) that adapt the public
 * operation shapes to their existing methods.
 */
type HandWritten = `computers.${string}` | "tokens.list" | "tokens.revoke";
export type PlatformCallName = Extract<PublicApiOperationName, AppOsCallName> extends infer N
  ? N extends AppOsCallName ? ((typeof APP_OS_OPERATIONS)[N]["target"] extends "platform" ? (N extends HandWritten ? never : N) : never) : never : never;
export type PlatformNamespaces = Node<PlatformCallName, "">;

export const GATEWAY_CALL_NAMES = (Object.keys(PUBLIC_API_BINDINGS) as PublicApiOperationName[]).filter((name) => {
  const operation: AppOsOperation = APP_OS_OPERATIONS[name];
  return operation.kind === "call" && operation.target === "gateway";
}) as GatewayCallName[];

export const PLATFORM_CALL_NAMES = (Object.keys(PUBLIC_API_BINDINGS) as PublicApiOperationName[]).filter((name) => {
  const operation: AppOsOperation = APP_OS_OPERATIONS[name];
  return operation.kind === "call" && operation.target === "platform" && !name.startsWith("computers.") && name !== "tokens.list" && name !== "tokens.revoke";
}) as PlatformCallName[];

/** Calls one operation and projects its result through the contract, so the SDK never returns unknown fields. */
export async function callOperation<N extends AppOsCallName>(
  transport: ClientTransport, name: N, input: unknown, options?: CallOptions,
): Promise<AppOsOutput<N>> {
  const operation: AppOsOperation = APP_OS_OPERATIONS[name];
  if (operation.kind !== "call") throw new MatrixClientError("invalid_request");
  const parsedInput = operation.input.safeParse(input ?? {});
  if (!parsedInput.success) throw new MatrixClientError("invalid_request");
  const result = await transport.call(name, parsedInput.data, options);
  const output = isStudioUiOperation(name) ? studioUiResponseSchema(parsedInput.data as StudioUiSelection) : operation.output;
  const projected = output.safeParse(result);
  if (!projected.success) throw new MatrixClientError("unavailable");
  return projected.data as AppOsOutput<N>;
}

export function buildNamespaces<Names extends AppOsCallName>(
  names: readonly Names[], transport: ClientTransport, into: Record<string, unknown> = Object.create(null),
): Node<Names, ""> {
  const root = into;
  for (const name of names) {
    const parts = name.split(".");
    let node = root;
    for (const part of parts.slice(0, -1)) node = (node[part] ??= Object.create(null)) as Record<string, unknown>;
    node[parts.at(-1)!] = (input?: unknown, options?: CallOptions) => callOperation(transport, name, input, options);
  }
  return root as Node<Names, "">;
}
