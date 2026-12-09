import type { MachineConnection } from "../primitives/primitive-model.js";

/** `LocalMachine.state` for This Mac and SSH machines (desktop `shared/local-terminals.ts`). */
export type LocalMachineState = "connecting" | "connected" | "needs_login" | "unreachable";

/** R18: local and SSH machine states map onto the same connection states as Matrix computers. */
export function localMachineConnection(state: LocalMachineState): MachineConnection {
  switch (state) {
    case "connected": return "connected";
    case "connecting": return "reconnecting";
    case "needs_login": return "signed-out";
    case "unreachable": return "offline";
    default: {
      const never: never = state;
      return never;
    }
  }
}

/** "This Mac" on macOS, "This computer" elsewhere (R32; sentence case like every computer name, Figma). */
export function localComputerLabel(platform: string): string {
  return /mac|darwin/i.test(platform) ? "This Mac" : "This computer";
}

/**
 * Studio shows the platform's fixed computer labels ("Main Computer", "Preview Computer", …) in sentence case,
 * as Figma does; a name the owner chose is shown as typed.
 */
export function displayComputerName(label: string): string {
  return /^(Main|Preview|Additional|Own|This) Computer$/.test(label) ? label.replace(/ Computer$/, " computer") : label;
}

export function localMachineMeta(state: LocalMachineState): string {
  return state === "connected" ? "ssh" : state === "connecting" ? "connecting" : state === "needs_login" ? "needs login" : "offline";
}
