import { useLayoutEffect, useRef } from "react";
import { AddMachineDialog } from "../terminal-window/AddMachineDialog";
import type { useSshMachines } from "../terminal-window/use-ssh-machines";

interface AddSshServerProps {
  ssh: Pick<ReturnType<typeof useSshMachines>, "add" | "install" | "sshLogin" | "tailscalePeers">;
  onClose: () => void;
  onAdded?: () => void;
  onOpenTerminal?: (id: string) => void;
}

/**
 * Add an SSH server from Welcome or signed-out Studio (R33). Reuses the existing machine dialog (ssh
 * config aliases, ssh-agent, Tailscale peers, core install); C2 adds the per-check proof screens.
 */
export function AddSshServer({ ssh, onClose, onAdded, onOpenTerminal }: AddSshServerProps) {
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  return (
    <AddMachineDialog
      open
      onClose={onClose}
      loadPeers={ssh.tailscalePeers}
      onInstall={ssh.install}
      onAdd={async (target, name, options) => {
        const outcome = await ssh.add(target, name, options);
        if (outcome.ok && mounted.current) onAdded?.();
        return outcome;
      }}
      onOpenSsh={async (target, options) => {
        const id = await ssh.sshLogin(target, options);
        if (!id || !mounted.current) return false;
        onOpenTerminal?.(id);
        return true;
      }}
    />
  );
}
