import type { AppOsCallName, AppOsSubscribeName } from "#app-os/operations";
import type { TerminalRef } from "#contracts-root";
import type { MatrixAppOs } from "#app-os/client";

/**
 * Compile-time checks, run by `bun run typecheck`. Never called or exported
 * from the package: each `@ts-expect-error` fails the build if its line starts
 * to compile.
 */
export async function appOsClientTypeCheck(matrix: MatrixAppOs, call: AppOsCallName, subscribe: AppOsSubscribeName, ref: TerminalRef): Promise<void> {
  await matrix.os.call("terminal.tabs.list");
  await matrix.terminal.tabs.list();
  await matrix.os.call("kernel.submit", { context: "x" });
  await matrix.os.subscribe("terminal.events", {}, { onEvent(event) { event.seq.toFixed(); } });
  const tab = await matrix.os.subscribe("terminal.tab.attach", { ref, mode: "control", cols: 80, rows: 24 }, {
    onEvent(frame) { if (frame.type === "output") frame.data.trim(); },
    onClose(reason) { reason.trim(); },
  });
  tab.send({ type: "input", data: "ls\r" });
  // @ts-expect-error -- kernel.submit needs a context
  await matrix.os.call("kernel.submit");
  // @ts-expect-error -- the name could be kernel.submit, which needs a context
  await matrix.os.call(call, {});
  // @ts-expect-error -- the name could be terminal.tab.attach, which needs a terminal
  await matrix.os.subscribe(subscribe, {}, {});
}
