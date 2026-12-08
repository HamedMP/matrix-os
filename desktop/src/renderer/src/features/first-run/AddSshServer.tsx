import { AddMachineDialog } from "../terminal-window/AddMachineDialog";
import { useSshMachines } from "../terminal-window/use-ssh-machines";

/**
 * Add an SSH server from Welcome or signed-out Studio (R33). Reuses the existing machine dialog (ssh
 * config aliases, ssh-agent, Tailscale peers, core install); C2 adds the per-check proof screens.
 */
export function AddSshServer({ onClose, onAdded, onOpenTerminal }: { onClose: () => void; onAdded: () => void; onOpenTerminal?: (id: string) => void }) {
  const ssh = useSshMachines();
  return (
    <AddMachineDialog
      open
      onClose={onClose}
      loadPeers={ssh.tailscalePeers}
      onInstall={ssh.install}
      onAdd={async (target, name, options) => {
        const outcome = await ssh.add(target, name, options);
        if (outcome.ok) onAdded();
        return outcome;
      }}
      onOpenSsh={async (target, options) => {
        const id = await ssh.sshLogin(target, options);
        if (id) onOpenTerminal?.(id);
        return id !== null;
      }}
    />
  );
}
