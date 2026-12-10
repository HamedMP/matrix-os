import { useMemo, useState } from "react";
import { ComputersPage, computersToTree, openComputer, useStudioComputers, type AddComputerChoice, type ComputersPageEntry, type TabSurfaceProps } from "@matrix-os/ui/studio";
import { COMPUTE_NODES_FLAG, useComputeNodePageEntries } from "@matrix-os/ui/compute-onboarding";
import { desktopComputersStore } from "../../stores/studio/computers";
import { useDesktopFlagLookup } from "./use-desktop-studio-flags";
import { useTabs } from "../../stores/tabs";
import { useUi } from "../../stores/ui";
import { useSshMachines } from "../terminal-window/use-ssh-machines";
import { useLocalTerminals } from "../terminal-window/use-local-terminals";
import { AddSshServer } from "../first-run/AddSshServer";
import { localStudioComputers } from "../first-run/local-studio-model";

const ADD_CHOICES: readonly AddComputerChoice[] = ["ssh", "matrix"];

function running(sessions: number): string | undefined {
  return sessions > 0 ? `${sessions} terminal${sessions === 1 ? "" : "s"}` : undefined;
}

/** The registered `__computers__` surface on Electron: every computer with Add and Remove (R23). */
export function DesktopComputersPage(_props: TabSurfaceProps) {
  const fleet = useStudioComputers(desktopComputersStore);
  const ssh = useSshMachines();
  const local = useLocalTerminals();
  // Paired machines come from the sidebar's own source and flag, so both count the same computers.
  const nodes = useComputeNodePageEntries({ enabled: useDesktopFlagLookup()(COMPUTE_NODES_FLAG) });
  const [addingSsh, setAddingSsh] = useState(false);
  const entries = useMemo<ComputersPageEntry[]>(() => {
    const facts = local.state.status === "ready" ? local.state.facts : [];
    const machines = ssh.state.status === "ready" ? ssh.state.machines : [];
    const localTree = localStudioComputers(typeof navigator === "undefined" ? "" : navigator.platform, facts, machines);
    const localEntries = localTree.map((c) => {
      const machine = machines.find((m) => `ssh:${m.name}` === c.id);
      return {
        id: c.id, label: c.label, kind: c.kind, connection: c.connection,
        kindLabel: c.kind === "local" ? "Local" : `SSH · ${machine?.target ?? c.label}`,
        version: machine?.version, running: running(c.projects.reduce((n, p) => n + p.sessions.length, 0)), removable: c.kind === "ssh",
      };
    });
    const matrixEntries = computersToTree(fleet, Date.now()).map((c) => ({
      id: c.id, label: c.label, kind: c.kind, connection: c.connection,
      kindLabel: c.kind === "owned" ? "Your machine" : "Matrix computer",
      version: fleet.computers[c.id]?.version, running: running(c.projects.reduce((n, p) => n + p.sessions.length, 0)),
      lastSeen: c.connection === "offline" ? c.meta : undefined,
    }));
    return [...matrixEntries, ...nodes, ...localEntries];
  }, [fleet, ssh.state, local.state, nodes]);
  return (
    <>
      <ComputersPage
        computers={entries}
        addChoices={ADD_CHOICES}
        onAdd={(choice) => {
          if (choice === "ssh") setAddingSsh(true);
          if (choice === "matrix") {
            useUi.getState().requestSettingsSection("billing");
            useTabs.getState().openTab({ kind: "settings", title: "Settings" });
          }
        }}
        onOpen={(id) => openComputer(id, entries.find((e) => e.id === id)?.label)}
        onReconnect={(id) => desktopComputersStore.reconnect(id)}
        onRemove={(id) => { if (id.startsWith("ssh:")) void ssh.remove(id.slice(4)); }}
      />
      {addingSsh ? <AddSshServer onClose={() => setAddingSsh(false)} onAdded={() => void ssh.refresh()} /> : null}
    </>
  );
}
