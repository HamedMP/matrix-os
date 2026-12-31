import type {
  APP_OS_HOST_OPERATIONS, AppOsCallName, AppOsErrorCode, AppOsEvent, AppOsInput, AppOsOperationName, AppOsOutput, AppOsSend, AppOsSubscribeName, MatrixAppOs,
} from "#app-os/index";
import type {
  MatrixOSBridge, MatrixOSErrorCode, MatrixOSOperations, MatrixOSSystem, MatrixOSTerminal, MatrixOSTerminalRef,
} from "../../../home/apps/_shared/matrix-os.js";

/**
 * Compile-time checks, run by `bun run typecheck`: default apps cannot import
 * this package, so their standalone declaration has to say what the registry says.
 */
/** Object types with the same fields, however they are put together. */
type Flat<T> = T extends object ? { [K in keyof T]: Flat<T[K]> } : T;
type Same<A, B> = (<T>() => T extends Flat<A> ? 1 : 2) extends (<T>() => T extends Flat<B> ? 1 : 2) ? true : false;
/** `true` for each name whose types agree, so an error shows the one that differs. */
type All<Keys extends string> = Record<Keys, true>;
type AppOperation = Exclude<AppOsOperationName, (typeof APP_OS_HOST_OPERATIONS)[number]>;
type AppCall = Exclude<AppOsCallName, (typeof APP_OS_HOST_OPERATIONS)[number]>;

type Declared<N extends AppOperation, Part extends string> = MatrixOSOperations[N] extends Record<Part, infer T> ? T : never;

export const names: Same<keyof MatrixOSOperations, AppOperation> = true;
export const errors: Same<MatrixOSErrorCode, AppOsErrorCode> = true;
export declare const inputs: { [N in AppOperation]: Same<Declared<N, "input">, AppOsInput<N>> };
export declare const outputs: { [N in AppCall]: Same<Declared<N, "output">, AppOsOutput<N>> };
export declare const events: { [N in AppOsSubscribeName]: Same<Declared<N, "event">, AppOsEvent<N>> };
export declare const sends: { [N in AppOsSubscribeName]: Same<Declared<N, "send">, AppOsSend<N>> };
inputs satisfies All<AppOperation>;
outputs satisfies All<AppCall>;
events satisfies All<AppOsSubscribeName>;
sends satisfies All<AppOsSubscribeName>;

/** What hosts provide is what apps were told, with no member missing on either side. */
export function provided(api: MatrixAppOs): { os: Omit<MatrixOSSystem, "subscribe">; terminal: NonNullable<MatrixOSBridge["terminal"]> } { return api; }
/** A generic method cannot be compared with another one, so each stream is. */
export function subscribed({ os }: MatrixAppOs): Pick<MatrixOSTerminal, "events" | "tab"> {
  return {
    events: (input, handlers) => os.subscribe("terminal.events", input, handlers),
    tab: { attach: (input, handlers) => os.subscribe("terminal.tab.attach", input, handlers) },
  };
}
export function told(terminal: MatrixOSTerminal): MatrixAppOs["terminal"] { return terminal; }
export const members: Same<keyof MatrixOSSystem, keyof MatrixAppOs["os"]> = true;

export async function used(os: MatrixOSSystem, ref: MatrixOSTerminalRef): Promise<void> {
  (await os.call("terminal.tabs.list")).workspaces.map(({ tabs }) => tabs[0]?.name.trim());
  const tab = await os.subscribe("terminal.tab.attach", { ref, mode: "control", cols: 80, rows: 24 }, {
    onEvent(frame) { if (frame.type === "output") frame.data.trim(); },
  });
  tab.send({ type: "input", data: "ls\r" });
  // @ts-expect-error -- a permission request needs a scope
  await os.call("permissions.request");
  // @ts-expect-error -- kernel.submit is for hosts only
  await os.call("kernel.submit", { context: "x" });
  // @ts-expect-error -- a dynamic result must be checked before use
  (await os.dynamic.call("notes.list")).length;
}
