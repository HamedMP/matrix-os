import type { MatrixComputerLabel } from "@matrix-os/contracts";

/**
 * The name the Store shows for this computer ("Installs on Main Computer"): the same fixed label the
 * platform gives the computer in Studio's sidebar, never the internal handle (copy pass P1). The
 * gateway knows only its runtime slot: primary is the Main Computer, any other slot an Additional one.
 */
export function storeComputerName(env: NodeJS.ProcessEnv): MatrixComputerLabel {
  const slot = env.MATRIX_RUNTIME_SLOT;
  return slot === undefined || slot === "" || slot === "primary" ? "Main Computer" : "Additional Computer";
}
