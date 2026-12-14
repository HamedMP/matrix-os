import { findLiveSpace, TerminalsError } from "@mos/client";
import type { SpaceId } from "@mos/contracts";
import { toast } from "@mos/ui/lib/toast";
import type { useRouter } from "@tanstack/react-router";

import { workspaceOf } from "../terminal/store";
import { liveWorkspaceKey, openLiveTerminal } from "./open-live";
import { computersPort } from "./use-computers";

const creating = new Set<SpaceId>();

const waitForTerminal = (id: SpaceId, address: string) => {
  const computers = computersPort();
  const lookup = () => {
    const ref = findLiveSpace(computers.snapshot(), id);
    if (!ref?.space.tabs.some((tab) => tab.terminals.includes(address))) return undefined;
    return ref.world.terminals.find((entry) => entry.address === address && entry.sessionId);
  };
  return new Promise<ReturnType<typeof lookup>>((resolve) => {
    const stop = computers.subscribe(check);
    const timer = setTimeout(() => {
      stop();
      resolve(undefined);
    }, 8000);
    function check() {
      const terminal = lookup();
      if (!terminal) return;
      clearTimeout(timer);
      stop();
      resolve(terminal);
    }
    check();
  });
};

export const newLiveTab = async (router: ReturnType<typeof useRouter>, id: SpaceId) => {
  if (creating.has(id)) return;
  const key = liveWorkspaceKey(id);
  const state = computersPort().snapshot();
  const ref = findLiveSpace(state, id);
  const port = ref && computersPort().terminals(ref.computer.id);
  if (!ref || !port?.editLive || state.tunnels[ref.computer.id]?.state !== "online") {
    toast({ title: "Reconnect this computer before opening a tab", tone: "failed" });
    return;
  }
  if (workspaceOf(key).tabs.length >= 32) {
    toast({ title: "Close a terminal tab before opening another", tone: "failed" });
    return;
  }
  creating.add(id);
  const origin = router.state.location.href;
  try {
    const { address, labelsPending } = await port.editLive({ kind: "newTab", spaceId: ref.space.id });
    if (labelsPending) toast({ title: "Tab saved. Some terminal locations could not be updated.", tone: "info" });
    const terminal = address && (await waitForTerminal(id, address));
    if (!terminal || workspaceOf(key).tabs.length >= 32) {
      toast({ title: "Tab created. Open it from the Space when it appears.", tone: "info" });
      return;
    }
    if (origin !== router.state.location.href) return;
    openLiveTerminal(key, terminal);
    void router.navigate({ to: "/spaces/$spaceId", params: { spaceId: id }, search: {} });
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    toast({
      title:
        error instanceof TerminalsError && error.reason === "conflict"
          ? "The Space changed"
          : "Could not confirm tab creation",
      body: "Check the Space before trying again.",
      tone: "failed",
    });
  } finally {
    creating.delete(id);
  }
};
