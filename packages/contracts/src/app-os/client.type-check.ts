import type { AppOsCallName, AppOsSubscribeName } from "#app-os/operations";
import type { MatrixAppOs } from "#app-os/client";

/**
 * Compile-time checks, run by `bun run typecheck`. Never called or exported
 * from the package: each `@ts-expect-error` fails the build if its line starts
 * to compile.
 */
export async function appOsClientTypeCheck(matrix: MatrixAppOs, call: AppOsCallName, subscribe: AppOsSubscribeName): Promise<void> {
  await matrix.os.call("terminal.tabs.list");
  await matrix.terminal.tabs.list();
  await matrix.os.call("kernel.submit", { context: "x" });
  await matrix.os.subscribe("terminal.events", {}, {});
  // @ts-expect-error -- kernel.submit needs a context
  await matrix.os.call("kernel.submit");
  // @ts-expect-error -- the name could be kernel.submit, which needs a context
  await matrix.os.call(call, {});
  // @ts-expect-error -- the name could be terminal.tab.attach, which needs a terminal
  await matrix.os.subscribe(subscribe, {}, {});
}
