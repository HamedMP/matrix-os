import { localComputerLabel, localMachineConnection, localMachineMeta, type StudioStatusKind, type TreeComputer, type TreeSession } from "@matrix-os/ui/studio";
import type { LocalMachine, LocalTerminalFact } from "../../../../shared/local-terminals";

const STATUS: Record<string, StudioStatusKind> = { idle: "idle", working: "working", done: "done", blocked: "needs-you", error: "failed" };

export function localFactStatus(fact: Pick<LocalTerminalFact, "status" | "finished">): StudioStatusKind {
  if (fact.finished) return "done";
  return fact.status ? STATUS[fact.status] ?? "idle" : "idle";
}

function toSession(fact: LocalTerminalFact): TreeSession {
  const status = localFactStatus(fact);
  return { id: fact.id, title: fact.title || "Terminal", kind: "terminal", status, meta: status === "needs-you" ? "Needs you" : status === "failed" ? "Failed" : undefined };
}

/**
 * Signed-out Studio's computers (R32): This Mac first, then each SSH machine with its own terminals.
 * A terminal on a machine has the id `<machine>/<id>`.
 */
export function localStudioComputers(platform: string, facts: readonly LocalTerminalFact[], machines: readonly LocalMachine[]): TreeComputer[] {
  const live = facts.filter((fact) => !fact.finished);
  const here = live.filter((fact) => !fact.id.includes("/")).map(toSession);
  const local: TreeComputer = {
    id: "local", label: localComputerLabel(platform), kind: "local", connection: "connected", meta: "local",
    projects: here.length > 0 ? [{ id: "home", name: "Home", meta: "~", sessions: here }] : [],
  };
  const ssh = machines.map((machine): TreeComputer => {
    const sessions = live.filter((fact) => fact.id.startsWith(`${machine.name}/`)).map(toSession);
    return {
      id: `ssh:${machine.name}`, label: machine.name, kind: "ssh", connection: localMachineConnection(machine.state), meta: localMachineMeta(machine.state),
      projects: sessions.length > 0 ? [{ id: "home", name: "Home", meta: "~", sessions }] : [],
    };
  });
  return [local, ...ssh];
}
