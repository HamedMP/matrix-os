import type { AppOsCallName, AppOsSubscribeName } from "#app-os/operations";
import type { TerminalRef } from "#contracts-root";
import type { MatrixAppOs } from "#app-os/client";
import { appOsFailure } from "#app-os/protocol";

/**
 * Compile-time checks, run by `bun run typecheck`. Never called or exported
 * from the package: each `@ts-expect-error` fails the build if its line starts
 * to compile.
 */
export async function appOsClientTypeCheck(matrix: MatrixAppOs, call: AppOsCallName, subscribe: AppOsSubscribeName, ref: TerminalRef): Promise<void> {
  await matrix.os.call("terminal.tabs.list");
  await matrix.terminal.tabs.list();
  await matrix.os.call("permissions.request", { scope: "apps.write" });
  await matrix.os.subscribe("terminal.events", {}, { onEvent(event) { event.seq.toFixed(); } });
  const tab = await matrix.os.subscribe("terminal.tab.attach", { ref, mode: "control", cols: 80, rows: 24 }, {
    onEvent(frame) { if (frame.type === "output") frame.data.trim(); },
    onClose(reason) { reason.trim(); },
  });
  tab.send({ type: "input", data: "ls\r" });
  // @ts-expect-error -- a permission request needs a scope
  await matrix.os.call("permissions.request");
  // @ts-expect-error -- nobody is asked about an ordinary scope
  await matrix.os.call("permissions.request", { scope: "chats.read" });
  appOsFailure("approval_required", "terminal.control", "");
  // @ts-expect-error -- nobody approves an ordinary scope
  appOsFailure("approval_required", "terminal.list", "");
  const unknownResult: unknown = await matrix.os.dynamic.call("notes.list");
  // @ts-expect-error -- a dynamic result must be checked before use
  unknownResult.length;
  // @ts-expect-error -- kernel.submit is for hosts only
  await matrix.os.call("kernel.submit", { context: "x" });
  // @ts-expect-error -- the name could be permissions.request, which needs a scope
  await matrix.os.call(call, {});
  // @ts-expect-error -- the name could be terminal.tab.attach, which needs a terminal
  await matrix.os.subscribe(subscribe, {}, {});
}
